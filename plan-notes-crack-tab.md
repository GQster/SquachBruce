# Plan notes: Crack tab

## Current Goal
Crack tab is implemented end-to-end; remaining work is final verification
(firmware build once PlatformIO cooperates) and memory/notes cleanup.

## Architecture & Key Files
- Firmware JSON API: `src/core/serial_commands/phone_commands.cpp`
  (`crackCallback`, registered in `createPhoneCommands`); exemption in
  `src/core/serialcmds.cpp`.
- Capture engine: `src/modules/wifi/crack_capture.{h,cpp}` -- targeted
  promiscuous callback (M1 ANonce/PMKID, M2 SNonce/MIC/EAPOL), opt-in deauth
  bursts via `wifi_atks` globals, hc22000 builder. Arbitration: `crackStop()`
  from `detector_commands.cpp` start and `tool_stream.cpp` toolPanelStart;
  capture task gives the radio up when a menu tool launches.
- Simulator mirror: `tests/sim/simulator.py` (`_crack`, `_crack_body`,
  capture progression in `advance`, `CRACK_HASH`/`CRACK_APS`).
- Page: `webui-usb/index.html` -- Crack tab/panel, `TABS`/`ABOUT`/
  `CONNECTED_IDS`, `renderCrack`/`handleCrackReply`/`updateCrackUi`,
  `parseHc22000` + WebCrypto quick check, demo `crack` branch/`demoTick`/
  `startDemo` state, Crack command-reference category.
- Docs: `docs/DETECTOR.md` updated; `webui-usb/commands.html` block mirrored
  from the page; published copies in `docs/`; `sw.js` cache v17.

## Protocol
```
crack scan
crack start <bssid> <channel> <deauth on|off> [b64ssid]
crack stop | status | export
crack deauth on|off
```
Replies: crack.scan/start/stop/status/deauth/export; unsolicited
`{"ev":"crack",...}` 1 Hz while capturing. Status body: running, bssid, ssid,
channel, deauth, beacons, eapol, m1, m2, pmkid, handshake, deauthSent, hash.

## Completed Steps
- Firmware capture module + phone API + registration + exemption +
  detector/tool arbitration hooks.
- Simulator crack state/handler/events + arbitration.
- Page Crack tab UI, routing, quick check (PBKDF2/HMAC-SHA1 via WebCrypto),
  demo board support, About, command reference.
- Docs (DETECTOR.md), commands.html sync, sw.js v17, docs/ copies synced.
- Tests: page.test.mjs (crypto in vm context, 2 Crack tests), test_simulator
  (`TestCrack`, 6 tests incl. demo-hash validity), test_conformance
  (crack prefix/tab/demo head/registration/CRACK_CPP fields/subcommands).
- Green: 81 page tests, 58 simulator tests, 27 conformance tests.

## Next Step
- Firmware compile check retry running in the background
  (`pio run -e esp32-s3-devkitc-1-psram`); first attempts hit a PlatformIO
  penv dependency-install environment error, not a source error.
- After the pull of 4494b81c (browser firmware flasher): re-ran everything
  -- 87 python + 90 node tests pass; flasher changes are intact in all
  overlapping files; webui-usb/doc pairs are byte-identical; sw cache is v17
  (the pulled commit also bumped it). Scanner subagent auditing the merge.
- Final `git diff` review.
