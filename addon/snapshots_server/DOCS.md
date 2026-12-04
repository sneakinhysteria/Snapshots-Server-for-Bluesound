# Snapshots Server for Bluesound

Stores BluOS speaker setups (stereo pairs, home cinema with surrounds and sub, levels, audio settings) and recalls them with one action. Setups are created in the BluOS app; this add-on snapshots and restores them.

Use it together with the **Snapshots Server for Bluesound** integration (HACS: `https://github.com/sneakinhysteria/ha-snapshots-server-for-bluesound`). The integration finds the add-on automatically.

## What runs here

- Snapshots and recall, with a silent playback check after each recall.
- CEC volume protection and volume when the TV starts (Helpers tab), activity log.
- Web UI in the sidebar (*Snapshots*).

Not included: AirPlay receivers (use Music Assistant's AirPlay receiver) and Bonjour announcement for the iOS/tvOS apps. These are part of the standalone Docker server.

## Options

- **port** (default `8090`): web UI and API port on the Home Assistant host. The speakers fetch the playback check stream from it, so it must be reachable from your network. The sidebar panel only works with 8090; with another port, open `http://<home-assistant-ip>:<port>`.

## Notes

- Uses the host network for speaker discovery.
- While Home Assistant restarts, the volume protection and TV start volume pause.
- Run only one instance with the volume protection and TV start volume switched on for the same speakers.
