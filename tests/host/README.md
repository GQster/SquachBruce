# Detector host unit tests

Run: `./run.sh` on Linux/macOS or `./run.ps1` on Windows (host `g++`
only; no PlatformIO, no hardware). Exit code is non-zero if any check
fails. `run.sh` builds with ASan+UBSan by default (`SANITIZE= ./run.sh`
to disable); sanitizers are off by default on MinGW.

## What is tested directly (real firmware code, nothing replicated)

- `src/core/radio_mem.h` - the WiFi/BLE DMA gates: a radio whose driver is
  already initialized passes even with a low largest DMA block (the RC-MEM
  regression), an uninitialized radio still needs the block.
- `src/core/serial_json.cpp` - base64 decode/encode edge cases (exact-size
  input accepted, over-maxOut rejected, malformed input, embedded NUL in the
  String variant, encode/decode round-trip).
- `src/modules/detector/signatures.cpp` — compiled and linked as-is:
  OUI/UUID/BT-name/SSID/manufacturer-ID lookups (incl. Flock HIGH
  MA-L vs LOW module-vendor rows, first-match-wins via the exact
  Flock default-MAC special case, table-duplicate/shadowing
  invariants, every OUI row reachable), AirTag/Find My payload
  patterns (separated/nearby/pairing, AirPods rejection), iBeacon,
  HomePod Siri, FMDN vs Eddystone, service-data UUID, Axon BWC,
  P2P-cam/V380/Vantrue SSID shapes, `confidenceFor`, pwnagotchi name.
- `src/modules/detector/detector.cpp` — `#include`d by the test TU so
  its anonymous-namespace internals are the actual firmware functions:
  `upsert` dedupe (MAC+type), RSSI smoothing/peak, 60 s expiry,
  confidence filter (snapshot/count/DETECTED/LOST), 128-entry
  eviction, snapshot ordering, `noteApBeacon` evil-twin rules,
  `processDeauth` thresholds/window/cooldown, `processWifiObs`
  precedence, `wifiRxCb` frame parsing, the NimBLE callback's BLE
  matching precedence (mfg → AirTag/Axon/FMDN → service data → UUID
  lists → 128-bit UUIDs → name, incl. confidence grading),
  `adFind`/`adCopyName`/`uuid128Matches`, hunt noting,
  `macString`/`parseMac`/JSON helpers, and the `start()`/`stop()` radio
  lifecycle (BLE-before-WiFi bring-up, trimmed WiFi buffer config, PSRAM
  task stack and the matching `vTaskDeleteWithCaps`, failure-path
  teardown, restart after stop).

## What is stubbed (`stubs/`)

Arduino `String`/`millis` (controllable fake clock — tests set
`g_fakeMillis`), `Serial`, TFT/menu, `esp_wifi`, NimBLE
device/scan/advertising objects, NVS, Bruce wifi/BLE helpers.
FreeRTOS queues are a real byte-copy FIFO so tests inspect exactly
what the callbacks queued; the recursive mutex is a no-op.

## Not covered

- `detectorTaskFn` loop (its callees and the parked-task exit path are
  tested individually), channel hopping, hunt event emission cadence,
  menu UI, serial commands, WebUSB page.
- Store thread-safety (single-threaded; mutex stubbed).
- Real NimBLE/ESP-IDF behaviour (address byte order, payload limits,
  promiscuous frame layout) — stubs mirror the documented shapes the
  firmware assumes; only hardware can confirm them.
- Timing on-device (dwell, queue depths under load).

## Characterized behaviour / suspected bugs

Tests marked `CHARACTERIZES` pin current behaviour that looks wrong;
they are expected to be updated when the firmware is fixed. Summary
(file:line in the parent report / git history): evil-twin table only
ever records the first BSSID per SSID and never expires records;
deauth cooldown is per-slot so slot theft resets it, and a 9th
concurrent sender is dropped; LOW→HIGH upgrade on refresh emits no
DETECTED event; OpenDroneID service-data (0xFFFA) matches nothing;
bare `Flock` SSID gets a null vendor label; the P2P-cam MED branch in
`processWifiObs` is unreachable (SSID shape matches first at HIGH);
`FS-<hex>` BLE name keeps HIGH confidence; `parseMac` accepts signs
and trailing junk; RSSI smoothing has a truncation deadband.
