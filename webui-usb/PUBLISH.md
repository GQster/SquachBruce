# Publish the Bruce Detector page (Grant does this himself)

The firmware's WebUSB landing page points at
**https://gqster.github.io/bruce-detector/** — publish this folder there:

1. On GitHub, create a **public** repo named exactly `bruce-detector`
   (account GQster). No README needed.
2. Upload the contents of this `webui-usb/` folder to the repo root:
   `index.html`, `manifest.webmanifest`, `sw.js`
   (drag-and-drop in the GitHub web UI works: "uploading an existing file").
   `PUBLISH.md` can go too or stay out — harmless either way.
3. Repo **Settings → Pages → Build and deployment**:
   Source = "Deploy from a branch", Branch = `main`, folder = `/ (root)`.
   Save.
4. Wait ~1 minute, open https://gqster.github.io/bruce-detector/ on the
   phone. You should see the Bruce Detector page with a Connect button.
5. Plug the board into the phone (native USB port). Chrome should offer
   to open the page automatically (WebUSB landing page). If not, open the
   URL manually / add to home screen — after first load it works offline.

Updating later: replace `index.html` in the repo; bump the cache name in
`sw.js` (`bruce-detector-v2` → `v3`) so phones pick up the new version.

## Test on your phone without the board (demo mode)

The page has a built-in simulated board. After publishing (or updating
`index.html` + `sw.js` in the repo):

1. On the phone, open https://gqster.github.io/bruce-detector/?demo=1
   — or open the plain URL and tap **Demo (simulated board)**.
2. A yellow **DEMO MODE** banner shows; fake detections (Flock, AirTag,
   Meta glasses, deauth alarm, evil twin, …) stream in over ~15 seconds.
3. Everything works against the sim: Start/Stop, Filter (try "All" to
   reveal the low-confidence skimmer/camera), List, Clear, and tapping a
   row to hunt it (RSSI meter updates ~4×/second as you "walk").
4. Tap **Exit demo** to return to the real Connect USB flow.

Demo detections are fake and labeled as such; nothing leaves the phone.
