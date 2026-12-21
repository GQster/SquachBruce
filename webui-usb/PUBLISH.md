# Publish the Bruce phone page (Grant does this himself)

The page is served from this same repo (SquachBruce is public) — no
separate repo needed. The firmware's WebUSB landing page points at
**https://gqster.github.io/SquachBruce/**

How it works: GitHub Pages classic mode serves the repo root or a
`/docs` folder. `webui-usb/` is the canonical page source; `docs/`
holds the published copies (`index.html`, `manifest.webmanifest`,
`sw.js`). A test in `tests/sim/run.sh` fails if the copies drift from
`webui-usb/`, so edit `webui-usb/`, re-copy to `docs/`, then push.

Publish steps (one time):

1. Push the `squach-detector` branch to `GQster/SquachBruce` so the
   `docs/` page files are on GitHub.
2. Repo **Settings → Pages → Build and deployment**:
   Source = "Deploy from a branch", Branch = `squach-detector`,
   folder = `/docs`. Save.
3. Wait ~1 minute, open https://gqster.github.io/SquachBruce/ on the
   phone. You should see the Bruce phone page (Detector/Navigator/Files/System/Terminal tabs) with a Connect button.
   (DETECTOR.md in `docs/` is published alongside it — harmless, the
   repo is public anyway.)
4. Plug the board into the phone (native USB port). The phone page
   talks over the USB wire and works while the detector scans
   full-time; starting a scan deliberately stops Bruce's built-in AP
   config page (served over the radio) so the radio is free for
   scanning. Chrome should offer
   to open the page automatically (WebUSB landing page). If not, open the
   URL manually / add to home screen — after first load it works offline.

Updating later: edit `webui-usb/index.html`, copy it (and `sw.js` /
`manifest.webmanifest` if changed) into `docs/`, bump the cache name in
`sw.js` (e.g. `bruce-detector-v3` → `v4`) so phones pick up the new version,
commit, push. If this branch ever merges to `main`, flip the Pages
branch setting to `main` once.

## Test on your phone without the board (demo mode)

The page has a built-in simulated board. After publishing:

1. On the phone, open https://gqster.github.io/SquachBruce/?demo=1
   — or open the plain URL and tap **Demo (simulated board)**.
2. A yellow **DEMO MODE** banner shows; fake detections (Flock, AirTag,
   Meta glasses, deauth alarm, evil twin, …) stream in over ~15 seconds.
3. Everything works against the sim, all tabs: Detector (Start/Stop,
   Filter "All" reveals low-confidence skimmer/camera, tap a row to hunt,
   history export), Navigator (tap WiFi → Sniffer; detector stops —
   arbitration; Back returns), Files (edit notes.txt and Save, mkdir,
   rename, delete; SD shows not mounted), System (sys info, Load/Save
   settings, WiFi/AP creds), Terminal (`sys info`, `menu get`, ↑ history).
4. Tap **Exit demo** to return to the real Connect USB flow.

Demo data is fake and labeled as such; nothing leaves the phone.
