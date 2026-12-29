// Recreates a stored snapshot: dissolve groups that differ, wait for the speakers to return
// to the LAN, rebuild fixed groups and sub pairings, restore levels and volume, then verify.

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BLUOS_PORT, bluosGet, bluosPost, getVolume, memberSyncStatus, splitHost, zoneHost, setSlaveLevel, setVolume, syncStatus, type SyncStatus } from './bluos.ts';
import { selfUrl } from './stream.ts';
import { expectVolume } from './origin.ts';
import { reconcileAirplay } from './airplay.ts';
import { discover, probeHosts } from './discovery.ts';
import { captureSnapshot, leaderChoices, withLeader, relevantSettings, isSurround, macResolver, setLatest, resolveMac, zoneKey, zoneMacs, type Snapshot, type SnapshotZone } from './snapshot.ts';
import { diffSettings, restoreSettings } from './settings.ts';
import { devices, kv, stateBus } from './store.ts';

export interface Job {
  id: string;
  snapshotId: number;
  snapshotName: string;
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt?: string;
  log: { t: string; level: 'info' | 'warn' | 'error'; msg: string }[];
  differences: string[];
  after?: Snapshot;      // setup read back at the end of the recall
  kind?: 'recall' | 'test';
  result?: { zone: string; current: string; choices: ConnectionResult[]; best?: string };
}

const jobs = new Map<string, Job>();

// Finished recalls (log with timestamps, no snapshot data), newest first; kept across restarts.
const HISTORY = 30;
type JobSummary = Omit<Job, 'after'> & { durationMs?: number; settleMs?: number };
export const recallHistory = (): JobSummary[] => kv.get<JobSummary[]>('recallHistory') ?? [];
function remember(job: Job, settleMs: number) {
  const { after: _after, ...rest } = job;
  const durationMs = job.finishedAt ? new Date(job.finishedAt).getTime() - new Date(job.startedAt).getTime() : undefined;
  kv.set('recallHistory', [{ ...rest, durationMs, settleMs }, ...recallHistory()].slice(0, HISTORY));
}

// Wait after speakers leave a home cinema group before grouping them again (configurable, for tests).
export const recallSettings = () => ({ settleSeconds: kv.get<number>('recallSettleSeconds') ?? 0 });
export function setRecallSettings(v: { settleSeconds?: unknown }) {
  const n = Number(v.settleSeconds);
  if (!Number.isFinite(n) || n < 0 || n > 120) throw Object.assign(new Error('settleSeconds must be between 0 and 120'), { statusCode: 400 });
  kv.set('recallSettleSeconds', Math.round(n));
}
let running: Job | undefined;

let last: Job | undefined;
export const getJob = (id: string) => jobs.get(id);
export const runningJob = () => running;
export const lastJob = () => last;

const DISSOLVE_TIMEOUT_MS = 180_000;
const GROUP_TIMEOUT_MS = 60_000;
// Speakers leaving a home cinema group needed time before they could form a working group again
// (BluOS 4.16: grouping after 15 s once produced a pair that never started playback). On 4.18.18,
// grouping right away worked in all tests (2026-11-19), so the default is 0; the playback check
// with restart fallback still catches a stuck group. Configurable via recallSettings().
const PLAYBACK_CHECK_MS = 20_000;

function startJob(snapshotId: number, snapshotName: string, kind: Job['kind'], run: (log: Log, job: Job) => Promise<void>): Job {
  if (running) throw new Error(`${running.kind === 'test' ? 'Connection test' : 'Recall'} of "${running.snapshotName}" is still running`);
  const job: Job = {
    id: randomUUID(), snapshotId, snapshotName, kind, status: 'running',
    startedAt: new Date().toISOString(), log: [], differences: [],
  };
  jobs.set(job.id, job);
  running = job;
  last = job;
  const log = (msg: string, level: Job['log'][number]['level'] = 'info') => {
    job.log.push({ t: new Date().toISOString(), level, msg });
    stateBus.emit('changed');
  };
  stateBus.emit('changed');

  run(log, job)
    .then(() => { job.status = job.differences.length ? 'failed' : 'done'; })
    .catch((e) => { log(String(e?.message ?? e), 'error'); job.status = 'failed'; })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      log(`Finished in ${((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000).toFixed(1)} s`);
      running = undefined;
      stateBus.emit('changed');
      try { remember(job, recallSettings().settleSeconds * 1000); } catch {}
    });
  return job;
}

export function startRecall(snapshotId: number, snapshotName: string, target: Snapshot): Job {
  return startJob(snapshotId, snapshotName, 'recall', (log, job) => recall(target, log, job));
}

/** Tests each possible leader of a stereo pair (silent stream) and suggests the one that plays best. */
export function startConnectionTest(snapshotId: number, snapshotName: string, target: Snapshot, zoneLeaderMac: string): Job {
  const z = target.zones.find((x) => x.leader.mac === zoneLeaderMac);
  if (!z || !leaderChoices(z).length) throw Object.assign(new Error('Only stereo pairs can be tested'), { statusCode: 400 });
  return startJob(snapshotId, snapshotName, 'test', (log, job) => connectionTest(z, log, job));
}

type Log = (msg: string, level?: 'info' | 'warn' | 'error') => void;

async function waitFor<T>(what: string, timeoutMs: number, check: (attempt: number) => Promise<T | undefined>): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    const r = await check(attempt).catch(() => undefined);
    if (r !== undefined) return r;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await sleep(1000);
  }
}

// Group changes can take longer than a normal request (the soundbar moves members to its own subnet).
// A timeout is not fatal: the outcome is checked by polling SyncStatus afterwards.
async function groupCommand(host: string, path: string, params: Record<string, string | number | undefined>, log: Log) {
  try {
    await bluosGet(host, path, params, 30_000);
  } catch (e: any) {
    if (e?.name !== 'TimeoutError') throw e;
    log(`${path} on ${host} did not answer within 30 s, checking result`, 'warn');
  }
}

const isFree = (p: SyncStatus) => !p.master && p.members.length === 0 && p.slaves.length === 0;

// Order and commands as in the BluOS app: the sub is unpaired first, as the app's "Unpair" button
// does it (POST with unpair=1; a plain GET left the soundbar holding on to the sub once), then the
// fixed group is dissolved and ordinary group members are removed.
async function dissolve(leader: SyncStatus, log: Log) {
  const fixed = leader.members.filter((m) => !m.isSub);
  const subs = leader.members.filter((m) => m.isSub);
  for (const s of subs) {
    log(`Unpairing ${s.name} from "${leader.name}"`);
    const path = `/RemoveSlave?slave=${encodeURIComponent(s.id)}&port=${s.port}`;
    try {
      await bluosPost(leader.host, path, { unpair: '1' }, 30_000);
    } catch (e: any) {
      if (e?.name !== 'TimeoutError') throw e;
      log(`Unpair on ${leader.host} did not answer within 30 s, checking result`, 'warn');
    }
    await waitFor(`${s.name} to be unpaired`, GROUP_TIMEOUT_MS, async () => {
      const now = await syncStatus(leader.host);
      return now.members.some((m) => m.isSub) ? undefined : now;
    });
  }
  if (fixed.length) {
    log(`Dissolving "${leader.name}"`);
    if (leader.zoneUngroup) await groupCommand(leader.host, leader.zoneUngroup, {}, log);
    else await groupCommand(leader.host, '/RemoveSlave', {
      slaves: fixed.map((m) => m.id).join(','), ports: fixed.map((m) => m.port).join(','),
    }, log);
  }
  for (const s of leader.slaves) {
    log(`Removing ${s.id} from group "${leader.name}"`);
    await groupCommand(leader.host, '/RemoveSlave', { slave: s.id, port: s.port }, log);
  }
}

async function waitUntilFree(macs: string[], log: Log): Promise<Map<string, SyncStatus>> {
  log(`Waiting for ${macs.length} speaker(s) to be ungrouped and reachable`);
  return waitFor('speakers to return to the LAN', DISSOLVE_TIMEOUT_MS, async (attempt) => {
    const known = devices.list().filter((d) => macs.includes(d.mac)).map((d) => d.lastIp).filter(Boolean);
    const lan = attempt % 5 === 4 ? await discover() : await probeHosts(known);
    const ready = macs.every((m) => { const p = lan.get(m); return p && isFree(p); });
    return ready ? lan : undefined;
  });
}

// A member that misses the ungroup command can stay on the soundbar's private network and only
// comes back after a factory reset. So every member must answer before anything is changed.
async function checkResponding(toDissolve: SyncStatus[], needed: string[], lan: Map<string, SyncStatus>, log: Log) {
  const nameOf = (mac: string, fallback: string) => devices.list().find((d) => d.mac === mac)?.name ?? fallback;
  const fail = (name: string) => {
    throw new Error(`${name} doesn't respond. Nothing was changed. Restart it, wait until it plays again, then recall.`);
  };
  const ok = new Set(lan.keys());
  for (const leader of toDissolve) {
    for (const m of [...leader.members, ...leader.slaves]) {
      const onLan = [...lan.values()].find((p) => p.host === zoneHost(m.id, m.port));
      if (onLan) continue;
      const s = await memberSyncStatus(leader.host, m).catch(() => undefined);
      if (!s?.mac) fail(`${'name' in m && m.name ? m.name : m.id} (in "${leader.name}")`);
      ok.add(s!.mac);
    }
  }
  for (const mac of needed) if (!ok.has(mac)) fail(nameOf(mac, mac));
  log('All speakers respond');
}

function hostOf(lan: Map<string, SyncStatus>, mac: string, name: string): string {
  const p = lan.get(mac);
  if (!p) throw new Error(`${name} (${mac}) not found on the network`);
  return p.host;
}

async function build(z: SnapshotZone, lan: Map<string, SyncStatus>, log: Log) {
  const leaderHost = hostOf(lan, z.leader.mac, z.leader.name);
  const label = z.groupName ?? z.leader.name;

  if (z.members.length) {
    const surround = isSurround(z);
    log(`Creating "${label}": ${z.leader.name} (${z.leader.channelMode}) + ${z.members.map((m) => `${m.name} (${m.channelMode})`).join(', ')}`);
    // Parameter set mirrors the BluOS app: distances are only sent for surround setups.
    await groupCommand(leaderHost, '/AddSlave', {
      channelMode: z.leader.channelMode,
      distance: surround ? z.leader.distance : undefined,
      group: z.groupName,
      ports: z.members.map((m) => splitHost(hostOf(lan, m.mac, m.name)).port).join(','),
      slaveChannelMode: z.members.map((m) => m.channelMode).join(','),
      slaveDistance: surround ? z.members.map((m) => m.distance ?? 0).join(',') : undefined,
      slaves: z.members.map((m) => splitHost(hostOf(lan, m.mac, m.name)).ip).join(','),
    }, log);
    await waitFor(`"${label}" to form`, GROUP_TIMEOUT_MS, async () => {
      const s = await syncStatus(leaderHost);
      return s.members.filter((m) => !m.isSub).length >= z.members.length ? s : undefined;
    });
  }

  if (z.sub) {
    log(`Pairing ${z.sub.name} with "${label}"`);
    await groupCommand(leaderHost, '/AddSlave', {
      // As the BluOS app sends it; a port only for subs on a non-default zone port (not seen in captures).
      pairSlave: 1, slave: splitHost(hostOf(lan, z.sub.mac, z.sub.name)).ip, slaveChannelMode: 'subwoofer',
      port: splitHost(hostOf(lan, z.sub.mac, z.sub.name)).port === BLUOS_PORT ? undefined : splitHost(hostOf(lan, z.sub.mac, z.sub.name)).port,
    }, log);
    await waitFor(`${z.sub.name} to pair`, GROUP_TIMEOUT_MS, async () => {
      const s = await syncStatus(leaderHost);
      return s.members.some((m) => m.isSub) ? s : undefined;
    });
  }

  for (const d of z.dynamicSlaves) {
    log(`Grouping ${d.name} with "${label}"`);
    const dh = splitHost(hostOf(lan, d.mac, d.name));
    await groupCommand(leaderHost, '/AddSlave', { slave: dh.ip, port: dh.port }, log);
  }
}

// Plays inaudible noise at volume 0 and checks that playback advances. A group can look complete
// in SyncStatus yet stay in "connecting" for any real audio (it still "plays" digital silence);
// only a restart of its speakers helps.
type Input = { url: string; title: string; audio: boolean };

// When the group was on an input (e.g. TV), switching back to it is the check: playing state with
// an audio format, twice in a row. Falls back to the noise check if the input stays silent.
async function inputPlays(leaderHost: string, input: Input, log: Log): Promise<boolean> {
  log(`Checking playback with input ${input.title}`);
  await bluosGet(leaderHost, '/Play', { url: input.url }, 15_000);
  // Playing with an audio format, steadily for 1.5 s (4 readings 0.5 s apart).
  let good = 0;
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    await sleep(500);
    const st = (await bluosGet(leaderHost, '/Status')).status ?? {};
    good = ['stream', 'play'].includes(st.state) && (st.quality || st.streamFormat) ? good + 1 : 0;
    if (good >= 4) return true;
  }
  return false;
}

async function playbackWorks(leaderHost: string, log: Log, input?: Input): Promise<boolean> {
  // An input without audio at the start (TV off) can't show that the group plays.
  if (input?.audio && await inputPlays(leaderHost, input, log).catch(() => false)) return true;
  log('Checking playback (silent)');
  expectVolume(leaderHost, 0, 'Recall (silent check)');
  await bluosGet(leaderHost, '/Volume', { level: 0, tell_slaves: 0 });
  try {
    await bluosGet(leaderHost, '/Play', { url: `${selfUrl(leaderHost)}/stream/check.flac` }, 15_000);
    const until = Date.now() + PLAYBACK_CHECK_MS;
    while (Date.now() < until) {
      await sleep(500);
      const st = (await bluosGet(leaderHost, '/Status')).status ?? {};
      if (['stream', 'play'].includes(st.state) && Number(st.secs) >= 2) {
        log(`Playback started after ${((Date.now() - until + PLAYBACK_CHECK_MS) / 1000).toFixed(1)} s`);
        return true;
      }
    }
    return false;
  } finally {
    await bluosGet(leaderHost, '/Stop').catch(() => {});
  }
}

async function rebootSpeakers(macs: string[], lan: Map<string, SyncStatus>, log: Log) {
  for (const mac of macs) {
    const p = lan.get(mac);
    if (!p) continue;
    log(`Restarting ${p.name}`);
    await bluosPost(`${splitHost(p.host).ip}:80`, '/reboot', { yes: '1' }).catch((e) => log(`Restart of ${p.name} failed: ${e.message}`, 'warn'));
  }
  await sleep(15_000); // let them go offline before polling for their return
}

/**
 * Builds a zone (unless it already matches) and checks it plays; on failure restarts its speakers
 * once and builds again.
 */
async function buildChecked(z: SnapshotZone, lan: Map<string, SyncStatus>, log: Log, job: Job, alreadyBuilt = false, input?: Input): Promise<Map<string, SyncStatus>> {
  if (!alreadyBuilt) await build(z, lan, log);
  if (!z.members.length && !z.sub) return lan;
  const label = z.groupName ?? z.leader.name;
  if (await playbackWorks(hostOf(lan, z.leader.mac, z.leader.name), log, input)) return lan;

  log(`"${label}" does not start playback, restarting its speakers`, 'warn');
  const leader = await syncStatus(hostOf(lan, z.leader.mac, z.leader.name));
  await dissolve(leader, log);
  lan = await waitUntilFree(zoneMacs(z), log);
  await rebootSpeakers([z.leader.mac, ...z.members.map((m) => m.mac)], lan, log);
  lan = await waitUntilFree(zoneMacs(z), log);
  await build(z, lan, log);
  if (!(await playbackWorks(hostOf(lan, z.leader.mac, z.leader.name), log, input))) {
    job.differences.push(`"${label}": playback does not start, even after restarting its speakers`);
    log(`"${label}" still does not start playback`, 'error');
  }
  return lan;
}

async function restoreLevels(z: SnapshotZone, lan: Map<string, SyncStatus>, log: Log) {
  const leaderHost = hostOf(lan, z.leader.mac, z.leader.name);
  const leader = await syncStatus(leaderHost);
  for (const m of leader.members) {
    const { mac } = await resolveMac(leader, m, lan);
    const target = m.isSub ? (z.sub?.mac === mac ? z.sub.levelDb : undefined) : z.members.find((t) => t.mac === mac)?.levelDb;
    if (target === undefined) continue;
    await setSlaveLevel(leaderHost, m, target);
  }
  log(`Levels restored for "${z.groupName ?? z.leader.name}"`);
  for (const w of await restoreSettings(leader, relevantSettings(z), macResolver(leader, lan))) log(w);
  await setVolume(leaderHost, z.volume);
}

function compare(target: Snapshot, actual: Snapshot): string[] {
  const diffs: string[] = [];
  const actualByLeader = new Map(actual.zones.map((z) => [z.leader.mac, z]));
  for (const t of target.zones) {
    const a = actualByLeader.get(t.leader.mac);
    const label = t.groupName ?? t.leader.name;
    if (!a) { diffs.push(`"${label}": leader ${t.leader.name} is not a group leader`); continue; }
    if (zoneKey(a) !== zoneKey(t)) { diffs.push(`"${label}": layout differs from snapshot`); continue; }
    for (const m of t.members) {
      const am = a.members.find((x) => x.mac === m.mac);
      if (am && Math.abs(am.levelDb - m.levelDb) > 0.25) diffs.push(`"${label}": ${m.name} level ${am.levelDb} dB, expected ${m.levelDb} dB`);
    }
    if (t.sub && a.sub && Math.abs(a.sub.levelDb - t.sub.levelDb) > 0.25)
      diffs.push(`"${label}": ${t.sub.name} level ${a.sub.levelDb} dB, expected ${t.sub.levelDb} dB`);
    for (const d of diffSettings(relevantSettings(t), relevantSettings(a))) diffs.push(`"${label}": ${d}`);
  }
  return diffs;
}

// Within a recall, ask the speakers at their known addresses (fast); scan the network only when a
// speaker the target needs is missing and not connected through a soundbar.
async function readLan(macs: string[]): Promise<Map<string, SyncStatus>> {
  const known = devices.list();
  const lan = await probeHosts(known.map((d) => d.lastIp).filter(Boolean));
  const missing = macs.filter((m) => !lan.has(m) && !known.find((d) => d.mac === m)?.directIp);
  return missing.length ? discover() : lan;
}

async function recall(target: Snapshot, log: Log, job: Job) {
  log('Reading current setup');
  const targetMacs = [...new Set(target.zones.flatMap(zoneMacs))];
  let lan = await readLan(targetMacs);
  const current = await captureSnapshot(lan);

  // Players on an input (TV/HDMI, optical, analog) are switched back to it at the end: the
  // playback check and regrouping leave them on another source, so TV sound would stay silent.
  const inputs = new Map<string, Input>();
  for (const p of lan.values()) {
    if (p.master) continue;
    const st = (await bluosGet(p.host, '/Status').catch(() => undefined))?.status;
    if (st?.service === 'Capture' && st.streamUrl) {
      inputs.set(p.mac, { url: String(st.streamUrl), title: String(st.title1 ?? st.streamUrl), audio: !!(st.streamFormat || st.quality) });
    }
  }

  const targetKeys = new Set(target.zones.map(zoneKey));
  const keep = new Set(current.zones.filter((z) => targetKeys.has(zoneKey(z))).map(zoneKey));
  const rebuild = target.zones.filter((z) => !keep.has(zoneKey(z)));
  for (const z of target.zones) if (keep.has(zoneKey(z))) log(`"${z.groupName ?? z.leader.name}" already matches`);

  // Ordinary groups first, so a fixed group inside one is on its own again before it is dissolved.
  const toDissolve = current.zones
    .filter((z) => !keep.has(zoneKey(z)) && (z.members.length || z.sub || z.dynamicSlaves.length))
    .sort((a, b) => Number(!!a.groupedWith) - Number(!!b.groupedWith));
  const leaders = toDissolve.map((z) => lan.get(z.leader.mac)).filter((p): p is SyncStatus => !!p);
  const needed = [...new Set(rebuild.flatMap(zoneMacs))];
  await checkResponding(leaders, needed, lan, log);

  for (const leader of leaders) await dissolve(leader, log);

  // A stereo pair that stays as it is and only joins another group doesn't have to be free.
  const keptNested = new Set(target.zones.filter((z) => z.groupedWith && keep.has(zoneKey(z))).map((z) => z.leader.mac));
  const free = needed.filter((m) => !keptNested.has(m));
  if (free.length) lan = await waitUntilFree(free, log);
  const settleMs = recallSettings().settleSeconds * 1000;
  if (needed.length && toDissolve.some(isSurround) && settleMs > 0) {
    log(`Letting speakers settle after leaving "${toDissolve.filter(isSurround).map((z) => z.groupName ?? z.leader.name).join('", "')}" (${settleMs / 1000} s)`);
    await sleep(settleMs);
  }

  // Fixed groups that join another group come first: they must exist (and are checked) before they are
  // attached. Once attached they aren't checked, as playing something on them would take them out again.
  const isBuilt = (z: SnapshotZone) => z.members.length || z.sub || z.dynamicSlaves.length;
  for (const z of rebuild.filter((x) => x.groupedWith && isBuilt(x))) lan = await buildChecked(z, lan, log, job, false);
  lan = await readLan(targetMacs);
  for (const z of target.zones) {
    if (z.groupedWith && keep.has(zoneKey(z)) && !lan.get(z.leader.mac)?.master) lan = await buildChecked(z, lan, log, job, true);
  }
  for (const z of rebuild.filter((x) => !x.groupedWith && isBuilt(x))) lan = await buildChecked(z, lan, log, job, false, inputs.get(z.leader.mac));

  lan = await readLan(targetMacs);
  // Groups that already matched are checked too: a recall of the active setup repairs a stuck group.
  for (const z of target.zones) {
    if (!z.groupedWith && keep.has(zoneKey(z)) && (z.members.length || z.sub)) lan = await buildChecked(z, lan, log, job, true, inputs.get(z.leader.mac));
  }
  lan = await readLan(targetMacs);
  // Inputs before levels: the soundbar keeps its sound settings per input, so they must be written
  // while the right one is playing.
  // Inputs stored in the snapshot win over the input a player was on before the recall.
  for (const z of target.zones) if (z.input) inputs.set(z.leader.mac, { ...z.input, audio: false });
  for (const [mac, input] of inputs) {
    const p = lan.get(mac);
    if (!p || p.master) continue; // group members play their leader's input
    // Already back on its input (the check used it): don't interrupt it again.
    const now = (await bluosGet(p.host, '/Status').catch(() => undefined))?.status;
    if (now?.streamUrl === input.url && ['stream', 'play'].includes(now.state)) continue;
    try {
      const zone = target.zones.find((z) => z.leader.mac === mac);
      if (zone) await setVolume(p.host, zone.volume); // before anything is audible
      await bluosGet(p.host, '/Play', { url: input.url }, 15_000);
      log(`${devices.list().find((d) => d.mac === mac)?.name ?? p.name}: input ${input.title}`);
    } catch (e: any) {
      log(`Could not switch back to input ${input.title}: ${e.message}`, 'warn');
    }
  }

  for (const z of target.zones) {
    try {
      await restoreLevels(z, lan, log);
    } catch (e: any) {
      log(`Could not restore levels/settings for "${z.groupName ?? z.leader.name}": ${e.message}`, 'warn');
    }
  }

  log('Verifying');
  const after = await captureSnapshot(await readLan(targetMacs));
  job.differences.push(...compare(target, after));
  job.after = after;
  setLatest(after);
  reconcileAirplay(after);
  if (job.differences.length) for (const d of job.differences) log(d, 'error');
  else log('Setup matches snapshot');
}

// ---- Connection test ----

export interface ConnectionResult { leader: string; name: string; startSec: number | null; stalls: number; stalledSec: number }
const TEST_MS = 40_000;

// Silent stream for 40 s: when playback starts, and how often and how long it stalls afterwards.
async function measureConnection(host: string): Promise<{ startSec: number | null; stalls: number; stalledSec: number }> {
  const before = await getVolume(host);
  expectVolume(host, 0, 'Connection test');
  await bluosGet(host, '/Volume', { level: 0, tell_slaves: 0 });
  const t0 = Date.now();
  let startSec: number | null = null, stalls = 0, stalledSec = 0, playing = false, lastT = t0;
  try {
    await bluosGet(host, '/Play', { url: `${selfUrl(host)}/stream/check.flac` }, 15_000);
    while (Date.now() - t0 < TEST_MS) {
      await sleep(1000);
      const st = (await bluosGet(host, '/Status').catch(() => undefined))?.status ?? {};
      const now = Date.now();
      const isPlaying = ['stream', 'play'].includes(st.state) && Number(st.secs) >= 1;
      if (startSec === null && isPlaying && Number(st.secs) >= 2) startSec = (now - t0) / 1000;
      if (startSec !== null) {
        if (playing && !isPlaying) stalls++;
        if (!isPlaying) stalledSec += (now - lastT) / 1000;
      }
      playing = isPlaying; lastT = now;
    }
  } finally {
    await bluosGet(host, '/Stop').catch(() => {});
    await setVolume(host, before, 'Connection test').catch(() => {});
  }
  return { startSec, stalls, stalledSec: Math.round(stalledSec) };
}

async function connectionTest(z: SnapshotZone, log: Log, job: Job) {
  const label = z.groupName ?? z.leader.name;
  const macs = zoneMacs(z);
  let lan = await readLan(macs);
  // Only from the stored layout, so other groups (e.g. a soundbar playing TV) stay untouched.
  const current = await captureSnapshot(lan);
  const live = current.zones.find((x) => zoneMacs(x).some((m) => macs.includes(m)));
  if (!live || !macs.every((m) => zoneMacs(live).includes(m)) || zoneMacs(live).length !== macs.length) {
    throw new Error(`Recall the snapshot first: the test starts from "${label}" as stored`);
  }
  const st = (await bluosGet(hostOf(lan, live.leader.mac, live.leader.name), '/Status')).status ?? {};
  if (['stream', 'play'].includes(st.state) && (st.streamFormat || st.quality)) throw new Error(`"${label}" is playing; stop playback first`);

  const names = new Map(devices.list().map((d) => [d.mac, d.name]));
  const choices: ConnectionResult[] = [];
  let builtWith = live.leader.mac;
  for (const mac of leaderChoices(z)) {
    const variant = withLeader(z, mac);
    log(`Testing with ${variant.leader.name} as leader (silent, 40 s)`);
    if (builtWith !== mac) {
      await dissolve(await syncStatus(hostOf(lan, builtWith, label)), log);
      lan = await waitUntilFree(macs, log);
      await build(variant, lan, log);
      builtWith = mac;
    }
    const r = await measureConnection(hostOf(lan, mac, variant.leader.name));
    choices.push({ leader: mac, name: names.get(mac) ?? variant.leader.name, ...r });
    log(`${variant.leader.name} as leader: ${r.startSec === null ? 'did not start within 40 s' : `started after ${r.startSec.toFixed(0)} s, ${r.stalls} stall(s), ${r.stalledSec} s stalled`}`);
  }
  // Back to the stored leader.
  if (builtWith !== z.leader.mac) {
    await dissolve(await syncStatus(hostOf(lan, builtWith, label)), log);
    lan = await waitUntilFree(macs, log);
    await build(z, lan, log);
  }
  const score = (r: ConnectionResult) => (r.startSec === null ? 1e6 : r.stalledSec * 10 + r.stalls * 5 + r.startSec);
  const best = [...choices].sort((a, b) => score(a) - score(b))[0];
  job.result = { zone: label, current: z.leader.mac, choices, best: best && best.leader !== z.leader.mac && score(best) < score(choices[0]) ? best.leader : undefined };
  log(job.result.best ? `Suggestion: ${best.name} as leader` : `${names.get(z.leader.mac) ?? z.leader.name} works best as leader (as stored)`);
}
