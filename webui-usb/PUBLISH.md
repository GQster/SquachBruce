# Publish the SquachBruce phone page (Grant does this himself)

The page is served from this same repo (SquachBruce is public) — no
separate repo needed. The firmware's WebUSB landing page points at
**https://gqster.github.io/SquachBruce/**

How it works: GitHub Pages classic mode serves the repo root or a
`/docs` folder. `webui-usb/` is the canonical page source; `docs/`
holds the published copies (`index.html`, `commands.html`,
`manifest.webmanifest`, `sw.js`, `flash.html`, `esptool-js.bundle.js`,
`esptool-js.LICENSE`, `firmware/manifest.json` + the merged firmware
bin in `firmware/`). A test in `tests/sim/run.sh` fails if the copies drift from
`webui-usb/`, so edit `webui-usb/`, re-copy to `docs/`, then push.

Publish steps (one time):

1. Push the `squach-detector` branch to `GQster/SquachBruce` so the
   `docs/` page files are on GitHub.
2. Repo **Settings → Pages → Build and deployment**:
   Source = "Deploy from a branch", Branch = `squach-detector`,
   folder = `/docs`. Save.
3. Wait ~1 minute, open https://gqster.github.io/SquachBruce/ on the
   phone or PC. You should see the SquachBruce page (Detector/WiFi/Bluetooth/RF/System/Terminal tabs) with a Transport selector and a Connect button.
   (DETECTOR.md in `docs/` is published alongside it — harmless, the
   repo is public anyway.)
4. Plug the board in (native USB port). The page talks over the USB
   wire and works while the detector scans full-time; starting a scan
   deliberately stops Bruce's built-in AP config page (served over
   the radio) so the radio is free for scanning.
   - **Android (Chrome):** Chrome should offer to open the page
     automatically (WebUSB landing page). If not, open the URL
     manually / add to home screen — after first load it works
     offline. Tap **Connect USB** (Transport Auto → WebUSB), pick
     the board.
   - **PC (Chrome/Edge):** open the URL, click **Connect USB**
     (Transport Auto → Web Serial), pick the board's COM/serial
     port. No port listed? Use **Show all devices/ports**. Web
     Serial failing? Auto falls back to WebUSB, or force either
     transport in the selector. Firefox/Safari are unsupported
     (neither WebUSB nor Web Serial).

Updating later: edit `webui-usb/index.html` (and `commands.html` for
the terminal command reference), copy it (and `sw.js` /
`manifest.webmanifest` if changed) into `docs/`, bump the cache name in
`sw.js` (e.g. `bruce-detector-v7` → `v8`) so devices pick up the new
version, commit, push. If this branch ever merges to `main`, flip the
Pages branch setting to `main` once.

## Test on phone or PC without the board (demo mode)

The page has a built-in simulated board. After publishing:

1. On the phone or PC, open https://gqster.github.io/SquachBruce/?demo=1
   — or open the plain URL and tap **Demo (simulated board)**.
2. A yellow **DEMO MODE** banner shows; fake detections (Flock, AirTag,
   Meta glasses, deauth alarm, evil twin, …) stream in over ~15 seconds.
3. Everything works against the sim, all tabs: Detector (single Start/Stop
   toggle, Filter "All" reveals low-confidence skimmer/camera, tap a row
   to hunt, history export), WiFi/Bluetooth/RF (ONE unified view per category: breadcrumb + menu with
   "Main Menu"/"Back"/main-menu "Files" entries hidden — Back/Home
   buttons and the System tab cover them;
   tap WiFi → Sniffer and the same view becomes the Sniffer panel;
   Bluetooth → BLE Spam shows its screen as crisp native text;
   quick panels: tap SDR Spectrum /
   Channel Analyzer / Sniffer / Evil Portal / BLE Scan and watch the fake
   data stream, SDR −/+ Freq, detector stops — arbitration; Stop tool or
   Back returns one level, Home returns to the Main Menu; launching
   Sniffer/Evil Portal from the WiFi menu auto-shows its panel), Files
   (edit notes.txt and Save, mkdir, rename, delete; SD shows not
   mounted), System (sys info, Load/Save settings incl. LED/pins/power/BLE API, Files section, WiFi/AP creds;
   screen-related settings are in a collapsed section), Terminal
   (`sys info`, `menu get`, ↑ history).
4. Tooltips work on touch too: on desktop hover any control; on a phone
   long-press a control (~0.5 s), or tap **? Tips** then tap any control
   to see what it does without activating it. Tap **? Tips** again to exit.
5. Tap **Exit demo** to return to the real Connect USB flow.

Demo data is fake and labeled as such; nothing leaves the device.

## Browser flasher (flash.html)

https://gqster.github.io/SquachBruce/flash.html flashes/updates the
board from a PC browser (Chrome/Edge, Web Serial + self-hosted
esptool-js, Apache-2.0). Linked from the page header and System tab.
PC Web Serial is the supported path; Android Chrome gets an
experimental WebUSB transport (Auto) — hold BOOT while plugging in
(ROM download mode). Untested on hardware.

Release steps for a new firmware build:

1. Rebuild (`pio run -e esp32-s3-devkitc-1-psram`), take the merged bin.
2. Replace the single bin in `webui-usb/firmware/` and
   `docs/firmware/` (delete the old one — one current bin only, repo
   size), named `SquachBruce-esp32s3-<commit>.bin`.
3. Update `firmware/manifest.json` in both trees: version (commit),
   date, file, size, sha256.
4. Bump the `sw.js` cache name in both trees (flash page + esptool
   bundle are precached; the 4 MB bin is runtime-fetched, never
   precached).
5. Run `tests/sim/run.sh` (conformance verifies manifest hash/size,
   single bin, docs drift), commit, push.
