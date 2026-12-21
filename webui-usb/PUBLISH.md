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
`sw.js` (`bruce-detector-v1` → `v2`) so phones pick up the new version.
