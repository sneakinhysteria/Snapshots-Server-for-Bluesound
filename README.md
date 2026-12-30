# Snapshots Server for Bluesound

Store and recall BluOS speaker setups with one button. BluOS lets a speaker belong to only one fixed group, so switching between, for example, a home cinema (soundbar + surrounds + sub) and a stereo pair (two speakers + sub) normally means rebuilding groups in the BluOS app. This app snapshots each setup once and recreates it on demand.

- **Snapshots**: fixed groups (stereo pairs, home cinema with channel roles and speaker distances), subwoofer pairing, member and sub levels, audio and subwoofer settings (listening mode, tone controls, crossover, phase, …), volume and mute. Also fixed groups that join another player's ordinary group (e.g. a stereo pair playing the soundbar's optical input), and the physical input a group plays when it is saved.
- **Recall**: dissolves what differs, rebuilds the setup, restores levels and settings, checks silently that the group actually plays, and verifies the result.
- **AirPlay 2 receiver** per setup for speakers without AirPlay 2 (e.g. 1st-gen Pulse Flex), active only while that setup is in place (Docker version only).
- **CEC volume protection**: learns volume changes a TV sends by itself over HDMI-CEC (e.g. periodic drift) and undoes them, without blocking the remote control.
- **Volume when the TV starts**: fixed volume or a maximum when a player switches to the TV input.
- **Activity log** of volume, input and format changes on all players (live).
- **Home Assistant**: runs as an add-on or alongside as a Docker container; the [integration](https://github.com/sneakinhysteria/ha-snapshots-server-for-bluesound) (HACS) adds a snapshot select, recall buttons, recall status and per-speaker status.
- Local only: uses the BluOS HTTP API (port 11000) on your network, no cloud account.

Setups are built in the BluOS app; this app only stores and recreates them.

<p>
  <img src="docs/screenshots/snapshots.png" alt="Snapshots tab: stored setups with recall buttons, the active one highlighted, and the current setup" width="49%">
  <img src="docs/screenshots/speakers.png" alt="Speakers tab: discovered speakers with model, firmware, role in the current setup and how they were found" width="49%">
</p>

## Requirements

- Docker on a computer in the same network as the speakers: a Linux host or NAS (recommended, all features), or a Mac or Windows PC with Docker Desktop (no AirPlay receiver, see [Mac and Windows](#mac-and-windows-docker-desktop)).
- Free TCP port 8095 (configurable), UDP 11430 (speaker discovery), and for AirPlay TCP 7000+ and UDP 319/320.
- Tested with Pulse Soundbar+, Pulse Sub+ and Pulse Flex (1st gen) on BluOS 4.16–4.18. Multi-zone devices (e.g. NAD CI 580) are supported but untested.

## Install with Docker Compose

```sh
mkdir snapshots-server-for-bluesound && cd snapshots-server-for-bluesound
curl -O https://raw.githubusercontent.com/sneakinhysteria/Snapshots-Server-for-Bluesound/main/deploy/docker-compose.yml
docker compose up -d
```

Open `http://<host>:8095`.

## Mac and Windows (Docker Desktop)

Step by step, for a Mac or Windows PC that stays switched on while you use the speakers. The server only runs while the computer is awake.

**What works and what doesn't:** snapshots, recall, inputs and volume, the CEC volume protection and the activity log all work. The AirPlay receivers don't: Docker Desktop runs containers in a virtual machine that can't announce them in your network. The iPhone/iPad/Apple TV app can't find the server by itself either; enter its address there by hand.

1. **Install Docker Desktop** from [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/) and start it. On Windows, accept the setup of WSL 2 if the installer asks, and restart the PC when asked. Wait until Docker Desktop says *Engine running*.

2. **Find your computer's IP address.**
   - Mac: System Settings → Wi-Fi (or Network → Ethernet) → *Details…* → *IP address*, e.g. `192.168.1.10`.
   - Windows: Settings → Network & internet → Wi-Fi (or Ethernet) → your network → *IPv4 address*.

   Your computer should keep this address. In your router, give it a fixed address (DHCP reservation) if you can.

3. **Create a folder** for the server, e.g. `Snapshots Server` in your home folder (Mac) or `Documents` (Windows). The server keeps its data in a `data` folder inside it.

4. **Download the compose file** [`deploy/docker-compose.desktop.yml`](deploy/docker-compose.desktop.yml) (on that page: *Download raw file*) into this folder and rename it to `docker-compose.yml`. On Windows, make sure it doesn't end in `.txt` (File Explorer → View → Show → *File name extensions*).

5. **Edit it** with TextEdit (Mac: Format → *Make Plain Text* first) or Notepad (Windows) and change three lines:
   - `TZ`: your time zone, e.g. `Europe/London`, `America/New_York`.
   - `BLUOS_SUBNETS`: your IP address with the last number replaced by `0`, followed by `/24`. For `192.168.1.10` that's `192.168.1.0/24`.
   - `PUBLIC_URL`: `http://` + your IP address + `:8095`, e.g. `http://192.168.1.10:8095`.

   Keep the quotes and the spaces at the start of the lines.

6. **Start the server.** Open a terminal in the folder:
   - Mac: open *Terminal* (Applications → Utilities), type `cd ` (with a space), drag the folder from Finder into the window and press Return.
   - Windows: in File Explorer, open the folder, click the address bar, type `cmd` and press Enter.

   Then run:

   ```sh
   docker compose up -d
   ```

   The first start downloads the server (a few hundred MB).

7. **Open** [http://localhost:8095](http://localhost:8095) on this computer, or `http://<your IP address>:8095` from a phone or tablet. On Windows, if a firewall window appears, allow access on *private networks*; otherwise the speakers can't reach the server and recalls fail at the playback check.

8. Go to the **Speakers** tab and click **Scan now**. Your speakers should appear within a minute.

**Starting automatically:** in Docker Desktop's settings, enable *Start Docker Desktop when you sign in to your computer*. The server then starts with it.

**Updating:** in the same folder run `docker compose pull` and then `docker compose up -d`. Your snapshots stay in the `data` folder.

**If no speakers appear:** check `BLUOS_SUBNETS` (the first three numbers must match your computer's IP address) and that the computer is in the same network as the speakers, not a guest network. After editing the file, run `docker compose up -d` again.

## Home Assistant add-on

[![Add add-on repository](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fsneakinhysteria%2FSnapshots-Server-for-Bluesound)

Or: Settings → Add-ons → Add-on store → ⋮ → *Repositories* → add `https://github.com/sneakinhysteria/Snapshots-Server-for-Bluesound` → install **Snapshots Server for Bluesound**. It runs without AirPlay and without the Bonjour announcement for the apps; default port 8090. Use it with the [Home Assistant integration](https://github.com/sneakinhysteria/ha-snapshots-server-for-bluesound), which finds it automatically:

[![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=sneakinhysteria&repository=ha-snapshots-server-for-bluesound&category=integration)

## Unraid

**Option A — Docker template (no plugins)**

1. Copy [`unraid/snapshots-server-for-bluesound.xml`](unraid/snapshots-server-for-bluesound.xml) to `/boot/config/plugins/dockerMan/templates-user/my-snapshots-server-for-bluesound.xml` on the flash drive (e.g. via the Unraid terminal: `wget -O /boot/config/plugins/dockerMan/templates-user/my-snapshots-server-for-bluesound.xml https://raw.githubusercontent.com/sneakinhysteria/Snapshots-Server-for-Bluesound/main/unraid/snapshots-server-for-bluesound.xml`).
2. **Docker** tab → **Add Container** → **Template**: select *snapshots-server-for-bluesound* under *User templates*.
3. Check the values (Network Type **Host**, AppData path, port) and click **Apply**.
4. Open the WebUI from the container's icon menu.

**Option B — manual Add Container**

Docker tab → Add Container, then set:

| Field | Value |
|---|---|
| Name | `snapshots-server-for-bluesound` |
| Repository | `ghcr.io/sneakinhysteria/snapshots-server-for-bluesound:latest` |
| Network Type | `Host` |
| WebUI | `http://[IP]:[PORT:8095]/` |
| Path `/data` | `/mnt/user/appdata/snapshots-server-for-bluesound` |
| Path `/var/run/dbus` | `/var/run/dbus` (host's D-Bus, for AirPlay announcements) |
| Variable `PORT` | `8095` |
| Variable `TZ` | your time zone, e.g. `Europe/Berlin` |

**Option C — Compose Manager plugin**

1. Docker tab → *Compose* section → **Add New Stack**, name it `snapshots-server-for-bluesound`.
2. *Edit Stack* → *Compose File*: paste [`unraid/compose-manager/docker-compose.yml`](unraid/compose-manager/docker-compose.yml) (adjust `TZ`).
3. *Edit Stack* → *UI Labels*: icon `https://raw.githubusercontent.com/sneakinhysteria/Snapshots-Server-for-Bluesound/main/public/icon.png`, WebUI `http://<server-ip>:8095` — or paste [`unraid/compose-manager/docker-compose.override.yml`](unraid/compose-manager/docker-compose.override.yml) as override with your server IP.
4. **Compose Up**. Updates: *Update Stack*.

Tip: if speakers drop out of a home cinema group or don't come back after it is dissolved, try switching off **Wi-Fi Direct** on the soundbar (BluOS app → soundbar → settings). The surrounds and sub then stay on your home network; in our setup that made home cinema recalls faster (about 10 s), and no speaker has got stranded since (observed for about two weeks). It needs good home Wi-Fi (or cables) at the speakers.

Tip: give the speakers fixed addresses (DHCP reservations) in your router. The app identifies speakers by MAC address and finds them again anyway, but other integrations (e.g. Home Assistant) may be configured by IP.

## Configuration

All settings are optional; defaults are detected automatically.

| Variable | Default | |
|---|---|---|
| `PORT` | `8095` | Web UI / API port |
| `TZ` | UTC | Time zone for the activity log |
| `BLUOS_SUBNETS` | auto | Comma-separated subnets to scan for players (/22 or smaller), e.g. `192.168.1.0/24` |
| `BLUOS_SCAN` | on | `off` disables the subnet scan (LSDP and known addresses only) |
| `PUBLIC_URL` | auto | Base URL the speakers use to fetch streams from this app, e.g. `http://192.168.1.10:8095` |
| `AVAHI_INTERFACES` | default-route interface | Own Avahi only: interfaces AirPlay receivers are announced on, e.g. `br0` |
| `AVAHI_HOSTNAME` | `snapshots-server-for-bluesound` | Own Avahi only: mDNS host name of the container |
| `AIRPLAY_INTERFACE` | default-route interface | Network interface the AirPlay receivers are announced and served on, e.g. `br0` |
| `MDNS` | on | `off` stops announcing the server via mDNS (`_bluossnapshots._tcp`) |
| `MDNS_NAME` | `Snapshots Server for Bluesound on <host>` | Name the server is announced under |
| `DATA_DIR` | `/data` | Database location |

**AirPlay announcements**: mount the host's D-Bus (`/var/run/dbus:/var/run/dbus`, included in the compose file and Unraid template) so the receivers are announced by the host's Avahi. With host networking, a second Avahi inside the container fights the host's one over the address records; both rename themselves ("Server-2", "-3", …) until the host's stops answering. If that happened, restart the host's Avahi (Unraid: `/etc/rc.d/rc.avahidaemon restart`). Without the mount (hosts without Avahi) the container runs its own.

**Server announcement**: the server announces itself as `_bluossnapshots._tcp` on its port, with TXT records `version=<commit>` and `path=/api`, so apps on the network find it without an address.

**Multi-zone devices** (e.g. NAD CI 580): further zones answer on ports 11010–11040 of the same IP; the server probes these ports on every BluOS device it finds and treats each zone as its own player ("MAC-port" as id; players on port 11000 keep their MAC). A restart always restarts the whole device. **Untested: we don't own such hardware.** Feedback via GitHub issues is welcome.

**Discovery**: players are found via LSDP (the Bluesound broadcast protocol, UDP 11430), previously known addresses, group members reported by their leader, and a scan of the host's local subnets. Some devices (1st-gen Pulse Flex, Pulse Sub+) don't announce themselves via LSDP or mDNS and are only found by the scan. Docker, VM and VPN interfaces are ignored.

## Usage

1. Build a setup in the BluOS app (e.g. stereo pair + sub).
2. In the web app, enter a name under *Current setup* and **Save**.
3. Repeat for other setups (e.g. home cinema).
4. **Recall** switches to a stored setup. The active setup is highlighted.
5. **Edit** changes stored values (settings, levels, volume, home cinema distances, AirPlay name). A changed distance rebuilds the group on recall, because distances can only be set when a group is created.

### AirPlay

Enter an *AirPlay name* in a setup's edit form. While that setup is active, an AirPlay 2 receiver with this name is offered (shairport-sync); the audio is streamed to the group as FLAC. Volume from the iPhone/iPad is applied to the BluOS player. Expect ~5–6 s delay (fine for music, not for video). AirPlay itself is limited to CD-quality audio.

BluOS only sees an untitled stream, so the app exposes what the AirPlay sender provides (title, artist, album, cover, progress) for other displays, with CORS enabled:

| Method | Path | |
|---|---|---|
| GET | `/api/airplay` | Receivers incl. `stream` path and `nowPlaying` |
| GET | `/api/airplay/<id>/nowplaying` | `title`, `artist`, `album`, `durationS`, `positionS` (at `positionAt`), `cover` (path), `coverUrl` (full URL), `playing` |
| GET | `/api/airplay/<id>/cover` | Cover image |
| GET | `/api/airplay/stream` | Live updates of all receivers (Server-Sent Events) |

A display can tell that a BluOS player is playing a receiver when the player's stream URL ends with the receiver's `stream` path.

### CEC volume protection (Helpers tab)

Some TVs change the soundbar volume over HDMI-CEC by themselves: at power-on, for "volume sync", or because of firmware bugs. Example: a Philips 58PUS8506 sent a CEC volume step every ~15 min 01 s, single or as a burst of three (first two ~0.13 s apart); for months upwards, later downwards. The Activity log shows such changes with `source: CEC`.

The app groups CEC volume changes into sequences and learns repeating patterns per player from the last 24 h: a regular interval (10 min – 2 h) with at least three matches. After a long pause, a change exactly one interval after another one picks a known rhythm up again. The Helpers tab shows the result in plain words ("every 15 min 01 s, down, 1–3 steps, 6× since 10:34") or that no pattern was found.

| Mode | |
|---|---|
| Off | Nothing |
| Detect only | Logs detections in Activity (default) |
| Undo automatic changes | Restores the previous volume when a change fits the learned rhythm (within about 2 % of the interval, at least 15 s, around the expected time). All other changes, however fast, are taken for the remote control and left alone. Both directions. |
| Lock volume | Undoes every CEC volume change; change the volume via the BluOS app or Home Assistant |

`GET /api/guard`, `PUT /api/guard {"mode": "undo"}`.

### Volume when the TV starts (Helpers tab)

When a player switches to a TV input (by default inputs named TV, HDMI or ARC; selectable), the app sets a **fixed volume** or **limits it to a maximum** a few seconds later. With the limit, CEC volume increases above it are also corrected for 90 s, since TVs and streaming boxes often send a volume shortly after power-on. `GET/PUT /api/tvstart` (`{"mode": "max", "level": 40, "inputs": ["TV"]}`; `inputs: null` = inputs named TV/HDMI/ARC, `[]` = none).

## Automation (Home Assistant, Node-RED, Shortcuts)

Snapshots can be recalled by name, and the current state is available as JSON. There is no authentication; keep the app on your local network.

| Method | Path | |
|---|---|---|
| POST | `/api/recall/<name>` | Recall a snapshot by name (case-insensitive, URL-encoded). Returns `202` with the job; `404` lists the available names; `409` while another recall runs. |
| GET | `/api/info` | Server id (stable), version, AirPlay availability |
| GET | `/api/state/stream` | Live state (Server-Sent Events, event `state`, full document on every change) |
| GET | `/api/state` | `active` (name of the snapshot matching the current setup or `null`), `names`, `recall` (last recall: `status` running/done/failed, `differences`), `airplay` |

```sh
curl -X POST http://192.168.1.10:8095/api/recall/Home%20Cinema
curl http://192.168.1.10:8095/api/state
```

### Home Assistant

Easiest: the [Snapshots Server for Bluesound integration](https://github.com/sneakinhysteria/ha-snapshots-server-for-bluesound) (in HACS). It finds the add-on automatically and gives you a snapshot select, recall buttons, a recall status sensor and per-speaker status.

Without the integration, add this to `configuration.yaml` (replace the address), then restart Home Assistant:

```yaml
rest_command:
  bluesound_recall:
    url: "http://192.168.1.10:8095/api/recall/{{ name | urlencode }}"
    method: post

rest:
  - resource: http://192.168.1.10:8095/api/state
    scan_interval: 30
    sensor:
      - name: Bluesound setup
        unique_id: bluesound_snapshots_setup
        value_template: "{{ value_json.active or 'none' }}"
        json_attributes: [names, recall, airplay]
      - name: Bluesound recall
        unique_id: bluesound_snapshots_recall
        value_template: "{{ value_json.recall.status if value_json.recall else 'idle' }}"

template:
  - select:
      - name: Bluesound snapshot
        unique_id: bluesound_snapshots_select
        state: "{{ states('sensor.bluesound_setup') }}"
        options: "{{ state_attr('sensor.bluesound_setup', 'names') or [] }}"
        select_option:
          - action: rest_command.bluesound_recall
            data:
              name: "{{ option }}"
```

This gives you:

- **`select.bluesound_snapshot`**: dropdown of all snapshots showing the active one; choosing an entry recalls it. New snapshots appear after the next sensor update.
- **`sensor.bluesound_setup`**: active snapshot (`none` if the speakers match no snapshot).
- **`sensor.bluesound_recall`**: `idle`, `running`, `done` or `failed`.
- **`rest_command.bluesound_recall`** for automations and buttons, e.g. switch to the home cinema when the TV turns on:

```yaml
automation:
  - alias: Home cinema when the TV turns on
    triggers:
      - trigger: state
        entity_id: media_player.tv
        to: "on"
    conditions:
      - condition: not
        conditions:
          - condition: state
            entity_id: sensor.bluesound_setup
            state: Home Cinema
    actions:
      - action: rest_command.bluesound_recall
        data:
          name: Home Cinema
```

A recall typically takes 10–40 s (up to 2 min if speakers have to be restarted); the speakers are silent meanwhile.

### Node-RED, iOS Shortcuts, scripts

Send `POST /api/recall/<name>` with any HTTP client (Node-RED *http request* node, Shortcuts *Get Contents of URL* with method POST). Poll `GET /api/state` until `recall.status` is no longer `running` if you need to wait for the result.

## How recall works

1. Read the current setup; groups that already match the snapshot are kept.
2. Check that every speaker involved responds; otherwise stop without changing anything.
3. Dissolve other groups via their leader, as the BluOS app does: unpair the sub first, then dissolve the fixed group.
4. Wait until the speakers are free and reachable (home cinema members may live on the soundbar's own network while grouped). An extra wait after leaving a home cinema group can be set under Helpers → Recall (default 0 s).
5. Rebuild with channel roles, group name and distances, then pair the sub.
6. Check that the group plays: via its input (e.g. TV) if that was playing, otherwise with a near-silent noise stream at volume 0. If it does not start, restart the group's speakers once and rebuild.
7. Switch to the input stored in the snapshot, or back to the one a player was on. Then restore levels, settings (only values that differ) and volume, read the setup again and report differences. Inputs come first because the soundbar keeps its sound settings per input.

Command formats for fixed groups and settings are not part of the public BluOS API documentation; they were taken from the BluOS app's network traffic (`docs/capture/`).

## API

| Method | Path | |
|---|---|---|
| GET | `/api/current[?cached=1]` | Current setup (+ ids of matching snapshots); `cached=1` returns the last stored read |
| GET | `/api/snapshots` | List snapshots |
| POST | `/api/snapshots` `{name}` | Save current setup |
| POST | `/api/snapshots/import` `{name, data}` | Store a snapshot from its data (same format as `data` in the list); 201, or 409 if the name exists |
| PATCH | `/api/snapshots/:id` `{name}` | Rename |
| PUT | `/api/snapshots/:id/values` `{zones}` | Edit stored values |
| POST | `/api/snapshots/:id/capture` | Replace with current setup |
| DELETE | `/api/snapshots/:id` | Delete |
| POST | `/api/snapshots/:id/recall` | Start recall, returns job |
| POST | `/api/snapshots/:id/test` `{zone}` | Connection test of a stereo pair: each speaker as leader, silent stream, start time and stalls; returns job (`result.best` = suggested leader) |
| PUT | `/api/snapshots/:id/leader` `{zone, leader}` | Store another speaker as the pair's leader |
| GET | `/api/jobs/:id`, `/api/jobs/running` | Recall progress |
| GET | `/api/jobs` | Last 30 recalls with timestamped logs |
| GET/PUT | `/api/recall/settings` | `{"settleSeconds"}`: wait after speakers leave a home cinema group (default 0) |
| GET | `/api/events?kind=volume` | Activity log |
| GET | `/api/events/stream` | Activity log, live (Server-Sent Events) |
| GET/PUT | `/api/guard` | CEC volume protection: status and learned patterns / `{"mode": "off\|detect\|undo\|lock"}` |
| GET/PUT | `/api/tvstart` | Volume when the TV starts / `{"mode": "off\|fixed\|max", "level", "inputs"}` |
| GET | `/api/airplay` | AirPlay receivers; `nativeAirplay`: MACs of speakers that announce AirPlay themselves (no receiver needed for zones they lead) |
| GET | `/api/zones` | Inputs, playing input and group volume per zone (group leader or single speaker) |
| POST | `/api/zones/:mac/input` `{id}` | Switch a zone to an input |
| PUT | `/api/zones/:mac/volume` `{level?, mute?}` | Set group volume / mute |
| GET | `/api/speakers[?scan=1]` | Speaker list (`scan=1` runs a full discovery); `link`: `ethernet`, `wifi` or `null` if unknown (needs Linux with host networking and speakers in the same subnet) |
| POST | `/api/speakers/:mac/restart` | Restart a speaker (202; 409 while a recall runs, when it doesn't respond, or when it is only reachable through a soundbar) |
| POST | `/api/recall/<name>` | Recall by name (see *Automation*) |
| GET | `/api/state` | Active snapshot, names, last recall (see *Automation*) |

## Development

```sh
npm install
npm run dev        # Node ≥ 22.18, runs TypeScript directly
npm run typecheck
docker build -t snapshots-server-for-bluesound .
```

## License

MIT for the code (see LICENSE). The icon files (`public/icon*.png`, `addon/snapshots_server/icon.png`, `logo.png`) are not covered by the MIT License: © Holger Schueler, all rights reserved (see NOTICE).
