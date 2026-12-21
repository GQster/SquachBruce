# Detector fork — ESP32-S3 + phone tool

Branch `squach-detector`, based on Bruce v1.17 (`2b6ba4d`). Goal: a bare
ESP32-S3 devkit (assumed N16R8: 16 MB flash / 8 MB octal PSRAM, native
USB) plugged into a phone becomes a Flipper-class WiFi/BLE tool, with the
phone as screen over the **USB cable** — the radio never serves the phone,
so it can channel-hop and scan full-time.

> ⚠️ **Untested on hardware.** This was built and compiled off-device.
> Boot on your exact board, detector accuracy, WebUSB behavior on your
> phone, USB current draw, and hunt mode all need a bench check. Upstream
> Bruce issue #2689 reports a headless N16R8 boot hang on some boards —
> if yours hangs at boot, that's the first suspect, not the detector.

## What was added

1. **Board env fix** — `esp32-s3-devkitc-1-psram` now uses
   `custom_16Mb.csv`, 16 MB flash, QIO (it previously inherited the 8 MB
   partition layout). Headless (dummy TFT), native USB CDC on boot. Build verified:
   SUCCESS, RAM 39.3% (128,616 B), Flash 24.5% (4,107,450 B of 16 MB).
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
   detector filter high|med|low
   detector hunt AA:BB:CC:DD:EE:FF | hunt off
   detector stream on|off        (unsolicited events, default on)
   ```
   Output is JSON lines; while running you get unsolicited
   `{"ev":"detect",…}`, `{"ev":"lost",…}`, `{"ev":"hunt","mac":…,"rssi":…}`.
   The phone UI talks to the board over the USB wire, so it works
   while the detector scans full-time — the radio is never used to
   serve the phone. What starting the detector *does* stop, deliberately,
   is Bruce's built-in AP config page (the WiFi access point + config
   WebUI Bruce normally serves over the radio), so the radio is free
   for channel-hopping scans. That AP config page is config only and
   is *not* the detector data path; the phone page (USB) below is.
4. **Phone page (USB)** (`webui-usb/index.html`) — single self-contained
   file, no CDN deps. Chrome on Android supports WebUSB (its Web Serial
   only lists Bluetooth devices, so CDC boards never appear there); the
   page implements a small CDC-ACM driver over WebUSB bulk endpoints:
   Connect (picker filtered to Espressif VID `0x303A`, plus a
   show-all-devices fallback), live detection list with confidence
   badges, start/stop, filter, tap-a-row-to-hunt RSSI meter, raw log.
   - **Must be HTTPS-hosted** (secure context) — e.g. GitHub Pages.
     `file://` or the board's HTTP AP page won't expose `navigator.usb`.
     Grant publishes it himself from this same repo (SquachBruce is
     public): see `webui-usb/PUBLISH.md` (Pages from branch
     `squach-detector`, folder `/docs`). Target URL:
     https://gqster.github.io/SquachBruce/ — nothing published yet.
     `webui-usb/` is the canonical page source; `docs/` holds the
     published copies (index.html, manifest, sw.js) and a sim test
     fails if they drift apart.
   - PWA manifest + service worker included; works offline after first load.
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

## Tests (host-side, all passing at last run)

- `tests/host/run.sh` — 610 checks, ASan+UBSan. Compiles the real
  `signatures.cpp` and `#include`s the real `detector.cpp` against stubs;
  nothing replicated. Covers signature tables (all 338 OUI rows
  reachable), dedupe/expiry/filter/eviction, deauth, evil-twin, BLE/WiFi
  callback matching, JSON/parseMac.
- `tests/sim/run.sh` — 79 tests: python board simulator speaking the
  exact JSON protocol (stdio/pty), page logic extracted unmodified into
  Node with mock `navigator.usb` (connect flow, fragmented packets,
  filter, hunt, byte-exact commands), and protocol conformance extracted
  from the C++ source at test time.
- QEMU: not pursued. Espressif QEMU isn't installed here and its S3 model
  doesn't usefully emulate WiFi/BLE/USB-OTG for this firmware; host tests
  + simulator cover the logic, hardware covers the rest.
- Bugs found by tests and fixed: stale hunt RSSI, lenient parseMac,
  invalid-UTF8 JSON, LOW→HIGH upgrade event, evil-twin record expiry,
  deauth cooldown slot theft, page status/filter/stream/connect bugs.
  Known remaining (documented in tests): OpenDroneID service-data not
  decoded, AirPods-block early return in isAirTagPayload, refresh
  sightings don't stream (page RSSI updates on List), FS-<hex> name
  graded HIGH.

## Usage

1. Flash, plug board into phone (USB-C, native USB port).
2. Chrome should offer to open https://gqster.github.io/SquachBruce/
   (landing page); or open it manually. Tap **Connect USB**, pick the
   board, **Start scan**. Detections stream in; tap a row to hunt it.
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
- **Drone Remote ID payloads aren't decoded yet** — drones are caught by
  OUI/SSID signatures only. Best next detector add.
- LOW-confidence rows are shared module-vendor OUIs and false-positive on
  dev boards; that's why the default filter is MED+.
- Power: scanning draw estimated ~1–1.5 W (roughly 5%/hr of phone battery
  plus screen) — **unverified estimate**, measure on the bench.
- Detector owns WiFi+BLE while running; other Bruce radio features need
  it stopped first (`detector stop` / ESC in menu).

## Transport options considered

- **v1 (implemented): WebUSB CDC page.** Detector events / FFT bins are
  tiny; throughput over CDC is a non-issue. Downside: page must be
  HTTPS-hosted and opened manually.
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
