// How a speaker is connected: by cable or Wi-Fi. BluOS doesn't report it, but identifies a player by
// its Ethernet MAC. The kernel's neighbour table has the MAC that actually answers at the player's
// address: the same one means cable, another one the player's Wi-Fi adapter.

import { readFileSync } from 'node:fs';
import { splitHost } from './bluos.ts';

export type Link = 'ethernet' | 'wifi';
type Neighbours = Map<string, string>; // IP → MAC

export function parseArp(text: string): Neighbours {
  const out: Neighbours = new Map();
  for (const line of text.split('\n').slice(1)) {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    if (mac && Number(flags) & 2 && mac !== '00:00:00:00:00:00') out.set(ip, mac.toUpperCase()); // 2 = complete entry
  }
  return out;
}

/** Linux with host networking only; elsewhere the table is missing or empty and nothing is reported. */
export function neighbours(): Neighbours {
  try { return parseArp(readFileSync('/proc/net/arp', 'utf8')); } catch { return new Map(); }
}

export function linkOf(mac: string, host: string, table: Neighbours): Link | null {
  const seen = table.get(splitHost(host).ip);
  if (!seen) return null;
  if (seen === mac.toUpperCase().slice(0, 17)) return 'ethernet'; // without the port of a multi-zone id
  // One MAC answering for several addresses is a router or repeater in between, not the speaker.
  return [...table.values()].filter((m) => m === seen).length > 1 ? null : 'wifi';
}
