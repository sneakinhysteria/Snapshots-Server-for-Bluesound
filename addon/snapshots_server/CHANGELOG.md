## 0.1.10

The speaker list shows whether a speaker is connected by Ethernet or Wi-Fi ("LAN" if unknown). Also in `/api/state` and `/api/speakers` as `link`.

## 0.1.9

CEC volume protection: only changes that fit the TV's rhythm are undone. Fast button presses on the remote are no longer mistaken for the TV, and rhythms shorter than 10 minutes are no longer learned from them.

## 0.1.8

- Snapshots store fixed groups that join another player's ordinary group, e.g. a stereo pair playing the soundbar's optical input. Save such snapshots again.
- Snapshots store the physical input (optical, analog, HDMI) a group plays and switch to it on recall. Existing snapshots keep the previous behaviour until they are saved again.
- Sound settings are restored after the input is selected, as the soundbar keeps them per input.

## 0.1.7

The active snapshot highlight updates live; no page reload needed.

## 0.1.6

Multi-zone devices: zone MACs reported as "MAC:port" are handled; LSDP also finds secondary zones. Still **untested, as we don't own such hardware**.

## 0.1.5

Multi-zone devices (e.g. NAD CI 580): further zones on ports 11010–11040 are discovered and handled as separate players. **Untested, as we don't own such hardware**; please report problems via GitHub issues.

## 0.1.4

No inputs and volume card (use Home Assistant's players); TV audio re-sync placeholder removed.

## 0.1.3

Volume when the TV starts: unticking all inputs now means none (it fell back to the default inputs).

## 0.1.2

Speaker status in /api/state (for the integration's per-speaker sensors).

## 0.1.1

AirPlay section hidden (the add-on has no AirPlay).

## 0.1.0

First version of the add-on.
