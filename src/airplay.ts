// AirPlay 2 receivers for BluOS zones that lack AirPlay 2 (e.g. a Pulse Flex stereo pair).
// One shairport-sync process per bridge outputs PCM on stdout; players fetch it as FLAC from
// /stream/airplay/<id>. A bridge only exists while its snapshot zone is the active layout.
// Session hooks (start/stop/volume) call back into /internal/airplay/<id>/<event>.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { clearNowPlaying, nowPlaying, nowPlayingBus, readMetadataPipe } from './metadata.ts';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bluosGet, syncStatus } from './bluos.ts';
import { expectVolume } from './origin.ts';
import { probeHosts } from './discovery.ts';
import { selfUrl, PCM } from './stream.ts';
import { zoneKey, type Snapshot } from './snapshot.ts';
import { devices, snapshots, stateBus } from './store.ts';

interface Bridge {
  id: string;            // stable per AirPlay name, used in URLs
  name: string;          // advertised AirPlay name
  leaderMac: string;
  index: number;         // offsets port and device id between instances
  proc: ChildProcess;
  sinks: Set<NodeJS.WritableStream>;
  playing: boolean;
}

const bridges = new Map<string, Bridge>();
const HOOK = join(import.meta.dirname, '..', 'docker', 'airplay-hook.sh');
const available = spawnSync('shairport-sync', ['-V']).status === 0;
let log: (msg: string) => void = console.log;

export const airplayAvailable = () => available;
export const setAirplayLogger = (fn: (msg: string) => void) => { log = fn; };

export const airplayId = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'airplay';
const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const metadataPipe = (id: string) => join(tmpdir(), `shairport-${id}-metadata`);

// Announce and serve receivers only on the LAN interface (the default route's), not on VPN interfaces such
// as Tailscale, where they showed up a second time. AIRPLAY_INTERFACE overrides it.
function lanInterface(): string | undefined {
  if (process.env.AIRPLAY_INTERFACE) return process.env.AIRPLAY_INTERFACE;
  try {
    const route = readFileSync('/proc/net/route', 'utf8').split('\n').slice(1).map((l) => l.trim().split(/\s+/));
    return route.find((f) => f[1] === '00000000' && f[7] === '00000000')?.[0];
  } catch { return undefined; }
}
const IFACE = lanInterface();

function config(b: Omit<Bridge, 'proc' | 'sinks' | 'playing'>): string {
  const hook = (event: string) => quote(`${HOOK} ${b.id} ${event}`);
  return `general = {
  name = ${quote(b.name)};
  output_backend = "stdout";
  port = ${7000 + b.index};${IFACE ? `
  interface = ${quote(IFACE)};` : ''}
  airplay_device_id_offset = ${b.index};
  // AirPlay volume is applied on the BluOS player; shairport's own attenuation made the output near-silent.
  ignore_volume_control = "yes";
};
stdout = {
  output_rate = ${PCM.rate};
  output_format = "S16_LE";
  output_channels = ${PCM.channels};
};
metadata = {
  enabled = "yes";
  include_cover_art = "yes";
  pipe_name = ${quote(metadataPipe(b.id))};
  pipe_timeout = 5000;
};
sessioncontrol = {
  run_this_before_play_begins = ${hook('start')};
  run_this_after_play_ends = ${hook('stop')};
  run_this_when_volume_is_set = ${hook('volume')};
  wait_for_completion = "no";
  allow_session_interruption = "yes";
};
`;
}

function start(name: string, leaderMac: string) {
  const id = airplayId(name);
  const used = new Set([...bridges.values()].map((b) => b.index));
  let index = 0;
  while (used.has(index)) index++;
  const conf = join(tmpdir(), `shairport-${id}.conf`);
  writeFileSync(conf, config({ id, name, leaderMac, index }));
  const pipe = metadataPipe(id);
  if (!existsSync(pipe)) spawnSync('mkfifo', [pipe]);
  const proc = spawn('shairport-sync', ['-c', conf], { stdio: ['ignore', 'pipe', 'pipe'] });
  const bridge: Bridge = { id, name, leaderMac, index, proc, sinks: new Set(), playing: false };
  proc.stdout!.on('data', (chunk: Buffer) => {
    for (const s of bridge.sinks) s.write(chunk);
  });
  proc.stderr!.on('data', (d: Buffer) => log(`[airplay ${name}] ${d.toString().trim()}`));
  proc.on('exit', (code) => {
    log(`[airplay ${name}] exited (${code})`);
    if (bridges.get(id) === bridge) bridges.delete(id);
  });
  bridges.set(id, bridge);
  readMetadataPipe(id, pipe, () => bridges.get(id) === bridge);
  log(`AirPlay receiver "${name}" started`);
  stateBus.emit('changed');
}

// Resolves once the process has exited: its ports (e.g. 7000) are only free then.
function stop(b: Bridge): Promise<void> {
  bridges.delete(b.id);
  clearNowPlaying(b.id);
  const exited = b.proc.exitCode !== null ? Promise.resolve() : new Promise<void>((resolve) => {
    const force = setTimeout(() => b.proc.kill('SIGKILL'), 5000);
    b.proc.once('exit', () => { clearTimeout(force); resolve(); });
  });
  b.proc.kill();
  for (const s of b.sinks) s.end();
  log(`AirPlay receiver "${b.name}" stopped`);
  stateBus.emit('changed');
  return exited;
}

let lastCurrent: Snapshot | undefined;

/** Starts receivers for snapshot zones that match the current layout, stops all others. */
export function reconcileAirplay(current = lastCurrent) {
  if (!available || !current) return;
  lastCurrent = current;
  const currentKeys = new Set(current.zones.map(zoneKey));
  const wanted = new Map<string, { name: string; leaderMac: string }>();
  for (const s of snapshots.list()) {
    for (const z of s.data.zones) {
      if (z.airplayName && currentKeys.has(zoneKey(z))) wanted.set(airplayId(z.airplayName), { name: z.airplayName, leaderMac: z.leader.mac });
    }
  }
  const stopping: Promise<void>[] = [];
  for (const b of [...bridges.values()]) {
    const w = wanted.get(b.id);
    if (!w || w.leaderMac !== b.leaderMac || w.name !== b.name) stopping.push(stop(b));
  }
  // A renamed receiver reuses the old one's ports: start it only after the old process has exited.
  latestWanted = wanted;
  starting = Promise.all([starting, ...stopping]).then(() => startWanted());
}

// Starts are chained, and always use the newest wanted set (a later reconcile may have changed it).
let starting: Promise<unknown> = Promise.resolve();
let latestWanted = new Map<string, { name: string; leaderMac: string }>();
function startWanted() {
  for (const [id, w] of latestWanted) {
    if (bridges.has(id)) continue;
    start(w.name, w.leaderMac);
    // A restart ends AirPlay sessions without the stop hook: stop players left on the old stream.
    leaderHost(w.leaderMac).then(async (host) => {
      const st = await bluosGet(host, '/Status');
      if (String(st?.status?.streamUrl ?? '').includes(`/stream/airplay/${id}`)) await bluosGet(host, '/Stop');
    }).catch(() => {});
  }
}

export function airplayStatus() {
  return [...bridges.values()].map((b) => ({
    id: b.id, name: b.name, leaderMac: b.leaderMac, playing: b.playing,
    stream: `/stream/airplay/${b.id}.flac`, nowPlaying: nowPlaying(b.id) ?? null,
  }));
}

export function pcmSource(id: string) {
  const b = bridges.get(id);
  if (!b) return undefined;
  return {
    playing: b.playing,
    subscribe(sink: NodeJS.WritableStream) {
      b.sinks.add(sink);
      return () => b.sinks.delete(sink);
    },
  };
}

async function leaderHost(mac: string): Promise<string> {
  const known = devices.list().find((d) => d.mac === mac);
  if (known?.lastIp) {
    const s = await syncStatus(known.lastIp).catch(() => undefined);
    if (s?.mac === mac) return s.host;
  }
  const lan = await probeHosts(devices.list().map((d) => d.lastIp).filter(Boolean));
  const p = lan.get(mac);
  if (!p) throw new Error(`Leader ${mac} not reachable`);
  return p.host;
}

// AirPlay volume: -30 (min) .. 0 (max) dB, -144 = mute. Mapped linearly to BluOS 0..100.
const toLevel = (airplayDb: number) => (airplayDb <= -30 ? 0 : Math.round(((airplayDb + 30) / 30) * 100));
let volumeTimer: NodeJS.Timeout | undefined;

export async function airplayEvent(id: string, event: string, arg?: string) {
  const b = bridges.get(id);
  if (!b) return;
  const host = await leaderHost(b.leaderMac);
  if (event === 'start') {
    b.playing = true;
    nowPlayingBus.emit('update', b.id, nowPlaying(b.id));
    log(`AirPlay "${b.name}": playback started`);
    await bluosGet(host, '/Play', { url: `${selfUrl(host)}/stream/airplay/${b.id}.flac` }, 15_000);
  } else if (event === 'stop') {
    b.playing = false;
    nowPlayingBus.emit('update', b.id, nowPlaying(b.id));
    log(`AirPlay "${b.name}": playback ended`);
    // Only stop the player if it is still playing this bridge, not another source.
    const status = await bluosGet(host, '/Status');
    if (String(status?.status?.streamUrl ?? '').includes(`/stream/airplay/${b.id}`)) await bluosGet(host, '/Stop');
  } else if (event === 'volume' && arg !== undefined) {
    const level = toLevel(Number(arg.split(',')[0]));
    if (!Number.isFinite(level)) return;
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      expectVolume(host, level, 'AirPlay');
      bluosGet(host, '/Volume', { level, tell_slaves: 0 }).catch(() => {});
    }, 250);
  }
}

export function stopAllAirplay() {
  for (const b of [...bridges.values()]) stop(b);
}

// ---- Speakers with AirPlay of their own ----
// Bluesound players with AirPlay 2 announce _airplay._tcp themselves (deviceid = their MAC). A bridge
// is only useful for zones whose leader doesn't; the UIs hide the AirPlay name field for the others.
let nativeAirplay: string[] = [];
let nativeReadAt = 0;
function readNativeAirplay() {
  nativeReadAt = Date.now();
  const p = spawn('avahi-browse', ['-rpt', '_airplay._tcp'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  p.stdout!.on('data', (d) => { out += d; });
  const kill = setTimeout(() => p.kill(), 10_000);
  p.on('error', () => clearTimeout(kill));
  p.on('close', () => {
    clearTimeout(kill);
    const macs = new Set<string>();
    for (const line of out.split('\n')) {
      if (!line.startsWith('=') || !/"manufacturer=Bluesound"/i.test(line)) continue;
      const id = line.match(/"deviceid=([0-9A-Fa-f:]{17})"/)?.[1];
      if (id) macs.add(id.toUpperCase());
    }
    nativeAirplay = [...macs].sort();
  });
}
/** MACs of speakers that announce AirPlay themselves; refreshed in the background every 5 minutes. */
export function nativeAirplaySpeakers(): string[] {
  if (Date.now() - nativeReadAt > 5 * 60_000) readNativeAirplay();
  return nativeAirplay;
}
if (available) readNativeAirplay();
