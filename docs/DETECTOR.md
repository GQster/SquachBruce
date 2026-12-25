# SquachBruce — ESP32-S3 + phone tool (full phone page)

SquachBruce is Grant's fork: branch `squach-detector`, based on Bruce
v1.17 (`2b6ba4d`) with the SquachWatch detector ported in (upstream
attribution under Licensing below). Goal: a bare
ESP32-S3 devkit (assumed N16R8: 16 MB flash / 8 MB octal PSRAM, native
USB) plugged into a phone becomes a Flipper-class WiFi/BLE tool, with the
phone as screen over the **USB cable** — the radio never serves the phone,
so it can channel-hop and scan full-time.

> ⚠️ **Untested on hardware.** This was built and compiled off-device.
> Boot on your exact board, detector accuracy, WebUSB behavior on your
> phone, Web Serial behavior on your PC, USB current draw, and hunt mode
> all need a bench check. Upstream
> Bruce issue #2689 reports a headless N16R8 boot hang on some boards —
> if yours hangs at boot, that's the first suspect, not the detector.

## What was added

1. **Board env fix** — `esp32-s3-devkitc-1-psram` now uses
   `custom_16Mb.csv`, 16 MB flash, QIO (it previously inherited the 8 MB
   partition layout). Headless (dummy TFT), native USB CDC on boot. Build verified:
   SUCCESS. Phase 2 rebuild: RAM 39.3% (128,880 B), Flash 24.7% (4,139,942 B of 16 MB); landing URL string verified in firmware.bin.
2. **Detector module** (`src/modules/detector/`) — passive surveillance-
   device detector ported from SquachWatch:
   - `signatures.{cpp,h}`: SquachWatch's signature tables, copied with
     attribution (OUI / BLE UUID / BT name / SSID / manufacturer-ID;
     first-match-wins; HIGH/MED/LOW confidence). Only the `state.h`
     include was swapped for trimmed local types.
   - `detector.{cpp,h}`: fresh engine (SquachWatch's 3.3k-line
     `detection.cpp` was deliberately not lifted). WiFi promiscuous RX →
     queue → task; channel hop 1–13 @ ~250 ms dwell; NimBLE BLE scan with
     SquachWatch's matching precedence (mfg data → AirTag/Axon/FMDN →
     service data → UUID lists → name). Dedupe by MAC+type, RSSI
     smoothing, 60 s expiry, confidence filter (default MED+), hunt mode
     (~4 Hz RSSI for one MAC).
   - Defensive extras: **deauth-flood alarm** and **evil-twin flag**
     (SquachWatch thresholds/rules; see `../MARAUDER-GAPS.md` in the
     workspace for the Marauder comparison).
   - WiFi menu entry **Detector** on screened boards; headless build
     compiles the same code against the dummy TFT.
3. **Serial JSON API** (`src/core/serial_commands/detector_commands.cpp`)
   — the primary interface, over native USB CDC:
   ```
   detector start | stop | status | list | clear
   detector radio wifi|ble       (which radio runs if both don't fit)
   detector filter high|med|low
   detector report networks|computers on|off   (opt-in extra categories, default off)
   detector hunt AA:BB:CC:DD:EE:FF | hunt off
   detector stream on|off        (unsolicited events, default on)
   ```
   Output is JSON lines; while running you get unsolicited
   `{"ev":"detect",…}`, `{"ev":"lost",…}`, `{"ev":"hunt","mac":…,"rssi":…}`.
   **One radio or two:** both radios run whenever they fit in internal
   memory. If they don't (some tools leave it fragmented), the detector
   and the Signal panel run one, and the WiFi/BLE tab open on the page
   decides which. `radio` in the status and signal events reports what is
   on: `{bleUp,wifiUp,canRun,owner,reason,dmaLargest}`. `reason` is `ok`,
   `degraded` (one radio only) or `low_memory` (both on, but starved). If
   the radio you switch to can't start, the previous one comes back.
   The phone UI talks to the board over the USB wire, so it works
   while the detector scans full-time — the radio is never used to
   serve the phone. What starting the detector *does* stop, deliberately,
   is Bruce's built-in AP config page (the WiFi access point + config
   WebUI Bruce normally serves over the radio), so the radio is free
   for channel-hopping scans. That AP config page is config only and
   is *not* the detector data path; the phone page (USB) below is.
4. **Phone/PC page (USB)** (`webui-usb/index.html`) — single
   self-contained file, no CDN deps, same JSON-lines protocol over
   either transport:
   - **Android (Chrome): WebUSB.** Android Chrome's Web Serial only
     lists Bluetooth devices, so CDC boards never appear there; the
     page implements a small CDC-ACM driver over WebUSB bulk endpoints.
   - **PC (Chrome/Edge): Web Serial** (`navigator.serial`), using the
     OS CDC driver / COM port instead of fighting Windows for a WebUSB
     interface claim. Opens 115200 8N1 — deliberately not 1200 baud
     (the ESP32-S3 native-USB bootloader "touch") — and asserts
     DTR/RTS once without toggling, so no reset pulse.
   - **Transport selector: Auto / WebUSB / Web Serial.** Auto prefers
     Web Serial on desktop and WebUSB on Android (never Web Serial
     first there), and falls back to the other transport if the
     preferred one is unavailable or fails to open/claim — but not
     when the user cancels a picker. Explicit selection is honored
     as-is. Connect picker is filtered to Espressif VID `0x303A`,
     plus a show-all-devices/ports fallback. Firefox/Safari support
     neither API and are unsupported.
   Live detection list with confidence badges, a single Start/Stop
   toggle, filter, tap-a-row-to-hunt RSSI meter, raw log — identical on
   both transports. Tooltips cover every control: hover on desktop,
   long-press (~0.5 s) or **? Tips** tap on touch screens.
   - **Must be HTTPS-hosted** (secure context) — e.g. GitHub Pages.
     `file://` or the board's HTTP AP page won't expose `navigator.usb`
     or `navigator.serial`.
     Grant publishes it himself from this same repo (SquachBruce is
     public): see `webui-usb/PUBLISH.md` (Pages from branch
     `squach-detector`, folder `/docs`). Target URL:
     https://gqster.github.io/SquachBruce/ — nothing published yet.
     `webui-usb/` is the canonical page source; `docs/` holds the
     published copies (index.html, commands.html, manifest, sw.js) and a sim test
     fails if they drift apart.
   - PWA manifest + service worker included; works offline after first load.
4b. **Full phone page (Phase 2).** The phone is the only screen and
   controls everything over USB; compute-heavy work is offloaded to the
   phone. Tabs: **Detector** (scan/hunt + history/stats/export, GPS
   tagging, HIGH alerts, hunt RSSI graph), **WiFi / Bluetooth / RF**
   (each tab is that category's menu tree in ONE unified view:
   breadcrumb + menu, swapping in place to a dedicated panel —
   WiFi hosts Channel/Sniffer/Evil Portal (Detector row hidden there — it has its own tab), Bluetooth hosts
   BLE Scan, RF hosts SDR — or crisp native tool-screen text;
   selecting a tab navigates the board menu to that category root,
   Home = category root, Back = one level, Back at root = main menu),
   **Crack** (pick a target AP, capture handshake/PMKID with an
   explicit off-by-default Deauth toggle, live capture status, export
   as hashcat `.hc22000`, ready-to-paste hashcat commands + wordlist
   guidance, and an in-browser quick check of common passwords via
   WebCrypto — trivial passwords fall on the phone, real cracking goes
   to hashcat on a PC),
   **System** (sys info, all Config settings — LED, audio, power,
   startup app, hide/show menus, device pins, BLE API, dev mode,
   BadUSB/BLE, factory reset, app store — screen-related ones in a
   collapsed section, saved WiFi, AP + AP-login creds, and the
   **Files** section: LittleFS/SD browse/edit/upload/download),
   **Terminal** (raw CLI + history, a collapsible searchable command
   list — tap inserts, never auto-runs — and a link to the full
   reference at `commands.html`, generated from the firmware's actual
   serial registrations and kept in sync by a conformance test). A collapsible **About** section
   at the bottom explains the selected/running tool (what, steps,
   output, limits) so the main UI stays terse. Demo mode simulates the whole
   board (menus/files/settings/sys), so every tab is testable with no
   hardware: `?demo=1`.
   - **Boot:** this board now boots to the **main menu**
     (`startupApp=""` board default) instead of sitting in the AP
     config page Esc-wait, so the category tabs are live at plug-in.
     A `startupApp` saved in `/bruce.conf` still overrides.
   - **Category tabs:** `loopOptions()` publishes a thread-safe snapshot
     (seq/type/title/index/labels/enabled/selected/active/running) on
     entry/redraw — including menus built from local option vectors
     (Config etc.), which the old global-`options` JSON got wrong.
     `optionsJSON`/`options` are aliases over the same snapshot.
     Launching injects presses / `forceMenuOption` so tools run on
     loopTask, never on the serial task. **Radio arbitration is
     explicit:** selecting a tool (not pure navigation — main-menu
     categories and submenus keep a scan running, so switching
     WiFi/Bluetooth/RF tabs does not stop the detector) stops the
     detector first; `detector start`/hunt is refused while a menu
     tool is running (`tool running: X`). "Main Menu", "Back",
     "Files" and "Config" entries are hidden in every menu list
     (display-only — firmware indices kept verbatim for
     `menu select`): Back/Home buttons and the System tab (Files
     section + all Config settings) cover them; in-tool file
     pickers are unaffected. Back goes up exactly one level (or
     exits a tool to its parent; at a category root, to the main
     menu); Home returns to the current category root. Firmware-side, Back is a single Esc
     consumption (`injectPress` stops when `check()` clears the flag)
     and Home is `returnToMenu` + repeated single Esc presses until
     the main-menu snapshot shows — holding Esc for a fixed window
     cascaded through every parent menu to home, which was the
     "Back takes me home" bug.
   - **Phone-compute offload (done):** detection history log with
     JSON/CSV export, opt-in GPS tagging (lat/lon/acc attached to
     detections), stats (counts by type/confidence, unique devices,
     first/last), vibrate + Notification on HIGH (toggle), hunt RSSI
     graph over the last 60 s. **Future candidates:** raw scan
     streaming with phone-side signature matching, SDR FFT waterfall
     rendering, pcap analysis on the phone.
   - **Unified category view + tool panels:** one card moved into the
     active WiFi/Bluetooth/RF tab — breadcrumb / title / one terse state line, one control bar
     (Back/Home/Refresh, plus Stop for panels and a Screen-text
     toggle for panel-less tools), and one content area that swaps
     in place: menu list while browsing, the dedicated panel while
     its tool runs, a Detector link panel while the detector runs,
     otherwise the tool's screen as **crisp native HTML text lines**
     parsed page-side from the tft_logger draw-call binlog
     (`screen stream on|off` / `screen get`, same bytes the WebUI
     `/getscreen` serves, base64 in
     `{"ev":"screen","seq":n,"w":W,"h":H,"data":"<b64 binlog>"}`,
     ≤4 Hz, only when changed, category tabs only, pauses when the
     tab is hidden). No scaled-canvas mirror: text ops are grouped
     into rows, images become placeholders, wide short rects become
     progress bars, shapes/pixels are dropped.
     Dedicated panels (`tool start <sdr|channel|sniffer|evilportal|ble>`,
     `tool stop`, `tool status`, `tool set freq_up|freq_down <steps>`
     for SDR; unsolicited `{"ev":"tool",...}` ~2 Hz, SDR up to 5 Hz)
     auto-show when their tool is launched from the menu. Channel /
     Sniffer / BLE are direct engines owned by `tool_stream.cpp`;
     SDR and Evil Portal publish from inside the running Bruce tool,
     so `tool start` only *arms* those panels — data flows once the
     tool is launched from its category menu.
     **Arbitration:** one radio owner at a time — `tool start` stops
     the detector, `detector start` is refused while a panel is
     armed/active, `tool start` is refused while a menu tool runs
     (except sdr/evilportal arming against their running tool), and
     selecting a menu tool stops any panel except navigation / the
     path into the armed sdr/evilportal tool. Stop tool / Back
     returns to the parent menu.
   - **Screen-text/panel limits (honest):** native text is draw
     calls, not pixels — images drawn on-device (binlog fn18) show
     as placeholders (not fetched over USB), purely graphical
     screens (graphs drawn as shapes) show little or no text, and
     if tft logging was off the log holds only SCREEN_INFO until
     the next redraw. Text entry inside tools (on-screen keyboard,
     file picker) is readable as text but not typeable from the
     page yet. The Sniffer
     panel is counters only (packets/EAPOL/handshakes/deauth/
     beacons) — **no pcap**; pcap capture stays with the Bruce
     Sniffer tool. Evil Portal captured credentials are masked per
     `bruceConfig.evilPortalPasswordMode`, exactly as saved to CSV,
     and only ever travel over the USB cable.
   - **Security:** USB physical access = full control — files,
     settings including passwords (`cfg get full`), reboot, raw CLI.
     No login on the phone page because the cable is the trust
     boundary; only plug into phones/PCs you trust. Passwords are
     redacted by default in `cfg get`.

   Feature map — phone page (USB) vs Bruce AP config page (radio):

   | Capability | Phone page (USB) | AP config page (radio) |
   |---|---|---|
   | Detector live data/hunt | yes, while scanning full-time | no (starting detector stops it) |
   | Crack capture (AP scan / handshake / PMKID / .hc22000) | yes (opt-in deauth, off by default) | no |
   | Menu navigation / launch tools | yes (WiFi/Bluetooth/RF tabs, Back = one level, Home = category root) | partial remote |
   | Tool screen | yes (native text from binlog, ≤4 Hz, category tabs) | yes (canvas `/getscreen`) |
   | Tool panels (SDR/Channel/Sniffer/Evil Portal/BLE) | yes (see limits) | no |
   | Files browse/edit/upload | yes | yes |
   | Settings / WiFi / AP creds | yes | yes |
   | System info / reboot | yes | partial |
   | Raw CLI terminal | yes | yes |
   | Works while radio scans | **yes — cable, not radio** | no, it *is* the radio |
   | Needs WiFi association | no | yes (join BruceNet) |

6. **WebUSB landing page (option 2, implemented).** The psram env builds
   with `ARDUINO_USB_MODE=0` (USB-OTG TinyUSB CDC-ACM — note the base
   env's `=1` is actually Hardware CDC/JTAG per arduino-esp32 boards.txt,
   despite Bruce's comment; HWCDC has no BOS descriptors and no BadUSB)
   plus `USB_WEBUSB_ENABLED=true` and
   `USB_WEBUSB_URL="https://gqster.github.io/SquachBruce/"`, using
   arduino-esp32's built-in BOS/WebUSB descriptor support
   (`cores/esp32/esp32-hal-tinyusb.c`, `USB.webUSB()/webUSBURL()`).
   Chrome should offer to open the page on plug-in. Verified: URL string
   is embedded in the built firmware. Not verified: actual Chrome
   notification on Grant's phone (hardware test).
   - Side effect: Bruce's `USBSerial` wrapper class was renamed
     `BruceUSBSerial` (2 call sites) because TinyUSB CDC mode defines
     `Serial` as `USBSerial`, colliding with the class name.
   - CDC serial still works for desktop terminals; BadUSB HID registers
     its interface on the same TinyUSB stack when invoked.
   - DTR/RTS are asserted after line coding; on native USB this shouldn't
     pulse reset like a UART-bridge board. If the board resets on
     connect, check that first.
   - PID varies by USB mode, hence VID-only filtering.
5. **Already in Bruce, no work needed:** ESP-SDR spectrum analyzer
   (~1.8–2.65 GHz receive-only on S3), WiFi attacks, Evil Portal, Karma,
   sniffer/pcap, BLE spam/suite, wardriving, BadUSB. No LTE/NoModem —
   deliberately dropped.

## Build & flash

**Browser flash (primary):** on a PC with Chrome/Edge, open
https://gqster.github.io/SquachBruce/flash.html (linked from the page
header and System tab), plug the board into its native USB port, click
**Connect & flash**, pick the port. Web Serial + self-hosted
esptool-js 0.5.7 (Apache-2.0) writes the merged image hosted in
`docs/firmware/` (manifest.json carries version/size/SHA-256; the page
verifies SHA-256 before flashing, checks the chip is ESP32-S3, and
MD5-verifies in flash). Erase-all is an off-by-default checkbox.
Android Chrome has no Web Serial for USB, so the flash page also has
an **experimental WebUSB transport** (Auto on Android): it implements
the esptool-js Transport interface over USB CDC-ACM bulk endpoints —
SLIP framing on bulk IN/OUT, CDC SET_LINE_CODING / SET_CONTROL_LINE_STATE
(DTR/RTS) control transfers for baud and reset signalling. Hold BOOT
while plugging into the phone so the board enumerates as the ROM
USB-Serial/JTAG device (303A:1001); the app-mode CDC device
re-enumerates on reset, which WebUSB can't follow without re-picking.
Untested on hardware; PC Web Serial remains the supported path. No port / connect
fails: hold BOOT, tap RESET (or replug holding BOOT), release, retry.

**Terminal fallback:** `esptool --chip esp32s3 write-flash 0x0 <bin>`
with the same merged bin, or PlatformIO upload below.

Releasing a new firmware to the flasher is automated by
`.github/workflows/flasher_firmware.yml` (rebuilds the psram env and
commits the regenerated bin + `manifest.json` into both
`webui-usb/firmware/` and `docs/firmware/` on firmware-source pushes to
`squach-detector`). To do it locally: rebuild, then
`python tools/sync_flasher_firmware.py` (copies the verified
`firmware.factory.bin` in as `SquachBruce-esp32s3-<commit>.bin`, one bin
per tree, and rewrites both `manifest.json`), run tests (conformance
checks hash + single-bin), commit/push. No `sw.js` cache bump is needed
for a firmware-only update — the bin/manifest are fetched fresh, never
precached.

```bash
python3 -m venv ~/workspace/esp32-tool/venv
~/workspace/esp32-tool/venv/bin/pip install platformio
cd ~/workspace/esp32-tool/bruce-fork
~/workspace/esp32-tool/venv/bin/pio run -e esp32-s3-devkitc-1-psram
# flash (board on native USB port; adjust port):
~/workspace/esp32-tool/venv/bin/pio run -e esp32-s3-devkitc-1-psram -t upload --upload-port /dev/ttyACM0
```

First build downloads the pioarduino platform + Arduino core + libs
(several hundred MB). Behind a TLS-intercepting proxy, PlatformIO's
downloads fail cert verification until the proxy CA is appended to the
venv's (and `~/.platformio/penv`'s) `certifi/cacert.pem`.

## Phone JSON API (serial, one JSON object per line)

Free-form args (paths, SSIDs, passwords, values, file data) are
**base64-encoded** — SimpleCLI quoting is fragile and they may contain
spaces. Chunks are ≤384 bytes (512 base64 chars) so lines stay well
under the 1024-byte RX buffer. Errors: `{"ok":false,"cmd":"...","error":"..."}`.
These prefixes are exempt from the legacy return-to-menu-after-command
behavior, and `saveFile()` no longer dumps the whole config (with
passwords) to Serial.

```
detector start [wifi|ble]|radio <wifi|ble>|stop|status|list|clear|filter high|med|low|report <networks|computers> <on|off>|hunt <mac|off>|stream on|off
sys info                       version/commit/device/chip/flash/heap+PSRAM
                               free+total/largest DMA/uptime/battery (null =
                               no gauge)/LittleFS+SD usage/wifi/detector/
                               webui/ble/menu state
sys reboot                     replies, then restarts
sys power <sleep|deepsleep|off>  sleep wakes on next sys info / key;
                               deepsleep/off need board support
sys bleapi <on|off|toggle>     BLE API (Config > Advanced)
sys serial <usb|uart>          dev-mode serial switch (uart = page
                               stops hearing the board)
sys factory_reset              reset config+pins, restart
sys appstore                   install JS app store if missing
menu get                       snapshot {seq,type,title,index,active,running,options[]}
menu up|down                   single injected press (one step)
menu back                      one level up / tool -> parent menu
                               (single Esc consumption, no cascade)
menu home                      unwind to main menu (returnToMenu +
                               repeated single Esc until main shows)
menu goto <n> [seq]            move highlight only (seq = stale guard)
menu select [n [seq]]          launch item n (or highlighted; Sel press if tool running)
menu stream on|off             unsolicited {"ev":"menu",...} on seq change
files list|stat <fs> <b64path> fs = littlefs|sd (sd reports not mounted here)
files mkdir|delete <fs> <b64path>     delete is recursive; / is refused
files rename <fs> <b64old> <b64new>
files read <fs> <b64path> <offset> <len<=384>   -> {size,eof,data:b64}
files write <fs> <b64path> <b64data<=384B>      single-shot
files write_begin <fs> <b64path> <total<=4MiB> / write_chunk <b64<=384B> /
      write_end / write_abort   (writes refused while a menu tool runs;
                                 paths normalized, .. escapes rejected)
cfg get [full]                 compact settings JSON, passwords "***"
                               unless full (settings get = same)
cfg set <key> <b64value>       bright dimmerSet tmz dst clock24hr
                               soundEnabled soundVolume wifiAtStartup
                               startupApp devMode mainMenuStyle themePath
                               priColor secColor bgColor disabledMenus
                               instantBoot keyboardLang
                               automaticTimeUpdateViaNTP bleName rotation
                               badUSBBLEKeyboardLayout badUSBBLEKeyDelay
                               badUSBBLEShowOutput wifiMac
                               evilWifiNames rfModule rfFreq rfFxdFreq
                               ledBright ledColor
                               ledBlinkEnabled ledEffect ledEffectSpeed
                               ledEffectDirection pin_<bus>_<field>
                               (cc1101/nrf24/pn532/sdcard/spi/i2c/uart/
                               gps/badusb + pin_irtx/irrx/rftx/rfrx/
                               buzzer/ibutton; cfg get also returns
                               startupApps, menuItems, hasLed/led, pins)
cfg wifi_list [full]           saved networks
cfg wifi_add <b64ssid> <b64pwd> | wifi_remove <b64ssid>
cfg ap <b64ssid> <b64pwd>      AP creds (SSID <=32, pwd 8-63)
cfg webui <b64user> <b64pwd>   AP config page login
cfg colors <pri565> <sec565> <bg565>
settings get|set|wifi_list|wifi_add|wifi_remove|ap|webui|colors ...
                               same JSON API via the legacy command name
screen get                     {seq,w,h,data:b64 binlog} one frame
screen stream on|off           unsolicited {"ev":"screen",...} <=4 Hz,
                               changed frames only (category tabs)
tool status                    {tool,running,detector,menuRunning}
tool start <sdr|channel|sniffer|evilportal|ble|signal> [wifi|ble]
                               arm/start panel (stops detector;
                               sdr/evilportal arm, then launch from
                               the category menu)
tool stop                      stop panel, return to parent menu
tool set freq_up|freq_down <steps>   SDR tuning (armed sdr panel)
tool set radio <wifi|ble>      signal panel: radio to run if both don't fit
                               unsolicited {"ev":"tool",...} ~2 Hz
crack scan                     APs: {count, aps:[{ssid,bssid,rssi,
                               channel,auth}]} (stops the detector scan)
crack start <bssid> <channel> <deauth on|off> [b64ssid]
                               targeted M1/M2/PMKID capture; deauth
                               bursts only when "on" (off by default)
crack stop                     stop capture (keeps captured material)
crack status                   {running,bssid,ssid,channel,deauth,
                               beacons,eapol,m1,m2,pmkid,handshake,
                               deauthSent,hash}
crack deauth on|off            toggle deauth while capturing
crack export                   {filename,hash} .hc22000 line, or
                               error "nothing captured"
                               unsolicited {"ev":"crack",...} 1 Hz
                               while capturing (same fields as status)
```

`.hc22000` lines are the hashcat mode-22000 format:
`WPA*02*MIC*MAC_AP*MAC_STA*ESSID*ANONCE*EAPOL*MESSAGEPAIR` for a
4-way handshake (MIC and EAPOL field with the MIC zeroed) and
`WPA*01*PMKID*MAC_AP*MAC_STA*ESSID*` for a PMKID. The page downloads
the exported line; the quick check recomputes PBKDF2(SSID) +
PTK/MIC (or PMKID) for a short common-password list in the browser
and never uploads anything. Deauth is a deliberate opt-in because it
disconnects real clients; `crack start` takes the radio (detector
stops) and detector/tool starts stop the capture.

## Tests (host-side, all passing at last run)

- `tests/host/run.sh` - 757 checks (detector 735 + radio memory gates 7 +
  serial JSON 15), ASan+UBSan (`run.ps1` on Windows).
  Compiles the real `signatures.cpp` + `remote_id.cpp` and `#include`s the
  real `detector.cpp` against stubs; nothing replicated. Covers signature
  tables (all 338 OUI rows
  reachable), dedupe/expiry/filter/eviction, deauth, evil-twin, BLE/WiFi
  callback matching, JSON/parseMac, start/stop radio lifecycle (BLE-before-
  WiFi order, trimmed WiFi buffers, PSRAM task stack + matching delete API,
  failure-path teardown), Remote ID decoding against
  reference-encoder vectors (Basic/Location/System) plus constructed
  Self/Operator messages, BLE/beacon/NAN extraction, invalid/truncated
  rejection, dedupe by UAS ID, rid JSON.
- `tests/sim/run.sh` - 180 tests (88 python + 92 node): python board
  simulator speaking the exact JSON protocol incl. sys/menu/files/cfg/
  crack/screen/tool (stdio/pty; menu stack: Back pops one level, Home goes
  straight to main, tool exit returns to parent menu), page logic
  extracted unmodified into Node with mock `navigator.usb` + mock
  `navigator.serial` (transport selection Android vs desktop,
  fallback, picker-cancel, connect flows, fragmented packets, filter,
  hunt, combined Start/Stop toggle, tooltips on hover/touch/`? Tips`,
  Main Menu/Back/Files/Config display filtering with firmware-index mapping,
  demo Back one-level / Home category-root semantics, SquachBruce
  branding, collapsed screen settings, unified category view + tool
  panels, Detector/WiFi/Bluetooth/RF/Crack/System/Terminal tabs against the
  demo board, About per tool, no repeated status text, history
  export, byte-exact commands), and protocol conformance extracted
  from the C++ source at test time.
- QEMU: not pursued. Espressif QEMU isn't installed here and its S3 model
  doesn't usefully emulate WiFi/BLE/USB-OTG for this firmware; host tests
  + simulator cover the logic, hardware covers the rest.
- Bugs found by tests and fixed: stale hunt RSSI, lenient parseMac,
  invalid-UTF8 JSON, LOW→HIGH upgrade event, evil-twin record expiry,
  deauth cooldown slot theft, page status/filter/stream/connect bugs.
  Known remaining (documented in tests): AirPods-block early return
  in isAirTagPayload, refresh
  sightings don't stream (page RSSI updates on List), FS-<hex> name
  graded HIGH.

## Usage

1. Flash, plug board into phone or PC (USB cable, native USB port).
2. **Android:** Chrome should offer to open
   https://gqster.github.io/SquachBruce/ (landing page); or open it
   manually. Tap **Connect USB** (Transport: Auto → WebUSB), pick the
   board, then **Start scan** (the button becomes **Stop** while
   scanning; on touch long-press any control or tap **? Tips** first for
   its tooltip).
   **PC:** open https://gqster.github.io/SquachBruce/ in Chrome/Edge,
   click **Connect USB** (Transport: Auto → Web Serial), pick the
   board's COM/serial port, **Start scan**. If the port doesn't appear,
   use **Show all devices/ports**; if Web Serial fails, Auto falls back
   to WebUSB (or force either in the Transport selector).
   Detections stream in; tap a row to hunt it.
   Or try every tab first with no board: open `?demo=1` / tap **Demo**.
   Tabs: Detector / WiFi (Sniffer, Evil Portal, Channel
   Analyzer, SDR menus; panels swap in place) / Bluetooth (BLE Scan
   panel, BLE Spam native text) / RF (SDR panel, RF tools) / System
   (settings incl. LED/pins/power/BLE API, Files section — edit
   notes.txt, save) / Terminal (`sys info`, `menu get`). Back = one
   level, Home = category root. About at the bottom follows the
   selected/running tool.
3. Or from any computer terminal: open the CDC port at 115200 and type
   `detector start`, then watch JSON events; `detector list` any time.

## Limits (honest list)

- **No sub-GHz / NFC / 125 kHz RFID / IR / iButton** without add-on
  modules — those are physical radios, not software. Phone NFC/IR don't
  substitute. Reserved pins for later modules: keep GPIO 19/20 (native
  USB), 35–37 (octal PSRAM) and strapping pins free; plan SPI for CC1101,
  I2C for PN532, an RMT-capable GPIO pair for IR.
- **2.4 GHz only** (S3). 5 GHz needs an ESP32-C5 board, which trades away
  native-USB BadUSB.
- **Drone Remote ID is decoded** (ASTM F3411/OpenDroneID,
  `src/modules/detector/remote_id.cpp`): BLE service data 0xFFFA,
  WiFi beacon vendor IE (OUI FA:0B:BC / Parrot 90:3A:E6) and WiFi NAN
  action frames. Basic ID, Location/Vector, Self ID, System (operator/
  takeoff position) and Operator ID messages, single or message pack.
  DRONE detections gain a `rid` JSON object (serial, lat/lon, altitude,
  height, speed, heading, status, operator position/ID, source);
  dedupe is by UAS ID across rotating BLE/WiFi addresses, enriched
  updates stream at most 1 Hz, hunt/expiry unchanged. Page shows the
  detail with map links; history JSON/CSV exports carry the fields;
  demo mode flies a simulated Remote ID track. Limits: Remote ID is
  unauthenticated (claims, not proof); operator position may be the
  takeoff point on broadcast modules; 5 GHz Remote ID and BLE
  long-range coded PHY are not heard on this board; Authentication
  messages are skipped, not verified.
- LOW-confidence rows are shared module-vendor OUIs and false-positive on
  dev boards; that's why the default filter is MED+.
- Power: scanning draw estimated ~1–1.5 W (roughly 5%/hr of phone battery
  plus screen) — **unverified estimate**, measure on the bench.
- Detector owns WiFi+BLE while running; selecting another menu item
  stops it automatically (arbitration above), and `detector start` is
  refused while a menu tool runs. Back/Home in a category tab, or
  `detector stop`, hands the radio back.
- Category tabs are one unified view (menu / panel / native tool-screen text from binlog draw
  calls, ≤4 Hz; on-device images are placeholders), and five tools
  have dedicated panels — but text entry inside tools (on-screen
  keyboard, file picker) is visible, not typeable from the page yet.
  Sniffer panel has no pcap; Evil Portal creds are masked per
  `evilPortalPasswordMode`; sdr/evilportal panels arm via `tool
  start` and flow once launched from the category menu (see 4b).

Config-menu coverage: System tab carries LED (boards with RGB LED;
this board reports none), audio, power, startup app, hide/show
menus, pins (CC1101/NRF24/PN532/SD/SPI/I2C/UART/GPS/BadUSB/IR/RF/
buzzer/iButton), BLE API, dev mode + serial switch, BadUSB/BLE,
factory reset, app store, device info. WiFi/RF Config extras moved too (WiFi MAC, evil WiFi names, RF
module/frequency/fixed). Not moved: touch calibration (no
touchscreen) and LoRa/ST25R/W5500/speaker/mic pins — use
Terminal/raw CLI or a future cfg key if needed.

## Transport options considered

- **v1 (implemented): WebUSB (Android) + Web Serial (PC) page.**
  Detector events / FFT bins are tiny; throughput over CDC is a
  non-issue. Downside: page must be HTTPS-hosted and opened manually
  (landing-page descriptor helps on Android).
- **WebUSB landing-page descriptor: implemented** (see item 6 above).
  arduino-esp32 already ships BOS/WebUSB support; it only needed TinyUSB
  OTG mode + two build flags. No vendor interface needed — Chrome on
  Android can claim the CDC interfaces (same approach as ESP Web Tools).
- **v2 alternative (documented only): USB CDC-ECM ethernet gadget**
  serving a web page over the cable. Android needs ethernet tethering
  toggled per connection, and Bruce's Arduino TinyUSB lacks the network
  class — it would need an ESP-IDF hybrid build. Higher risk, no v1 need.

## Licensing

Bruce is AGPL-3.0; SquachWatch is GPL-3.0. This fork keeps both
attributions. Personal use is fine; distributing binaries requires
publishing corresponding source under AGPL/GPL terms. Nothing here has
been pushed or published.
