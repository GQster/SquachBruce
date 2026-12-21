# Detector simulation + WebUSB/Web Serial page tests

No hardware needed. Run everything:

```bash
tests/sim/run.sh        # python3 stdlib + node built-in test runner
```

## Files

| File | What |
|---|---|
| `simulator.py` | Board simulator (python3 stdlib only). Speaks the exact serial JSON protocol (detector + sys/menu/files/cfg phone API) over stdio or a pty; scripted detect/lost/hunt events, fake menu tree/files/settings. |
| `test_simulator.py` | Simulator behaviour: every command/reply (incl. sys/menu/files/cfg, arbitration, traversal guards, redaction), filter, stream, hunt, expiry, channel hop, stdio + pty transports. |
| `test_conformance.py` | Protocol conformance: field names/order/types, reply templates, subcommands and vocab are **extracted from the firmware C++ at test time** and asserted against simulator output, the page, and `docs/DETECTOR.md`. Firmware drift breaks these. |
| `page.test.mjs` | Page logic vs mock `navigator.usb` + mock `navigator.serial` (transport selection Android vs desktop, fallback, picker-cancel). **Direct extraction**: the `<script>` block is pulled from `webui-usb/index.html` unmodified and run in a Node `vm` with a fake DOM + mock WebUSB device; only a test hook is appended (same scope) to expose internals. Not a replication — page changes are tested as-is. Fake-DOM limit: `innerHTML` is kept as a string with a `<td>` skeleton, so some render assertions check the generated HTML rather than a parsed tree. |
| `run.sh` | Runs all of the above. |

## Simulator usage

```bash
./simulator.py                 # stdio: type `detector start`, watch JSON
./simulator.py --pty           # prints pty slave path on stderr; open it
                               # like a serial port (e.g. screen <path> 115200)
./simulator.py --no-script     # no scripted detections
./simulator.py --scenario s.json --tick-ms 50
./simulator.py --lf            # LF endings (firmware println = CRLF, default)
```

Scenario JSON: `{"detections":[{"atMs":0,"mac":"AA:..","type":"FLOCK",
"conf":"high","rssi":-60,"ch":6,"ble":false,"name":"x","vendor":"y",
"lostAfterMs":20000,"rssiWalk":[-60,-55]}]}` — `atMs` is relative to the
first `detector start`. The `BoardSimulator` class (`handle_line`,
`advance(ms)`, `inject(det)`) is deterministic on a virtual clock; tests
drive it directly.

## Protocol (as implemented in firmware)

Commands (one per line; page sends LF, firmware reads to `\n` and trims):

```
sys info|reboot|power|bleapi|serial|factory_reset|appstore
menu get|up|down|select [n [seq]]|back|home|goto <n> [seq]|stream on|off
files list|stat|mkdir|delete|rename|read|write|write_begin|write_chunk|write_end|write_abort
cfg get [full]|set <key> <b64>|wifi_list [full]|wifi_add|wifi_remove|ap|webui|colors
settings get|set|...                        (same JSON API as cfg)
detector start|stop|status|list|clear      (bare `detector` = status)
detector filter high|med|low               (aliases medium, all; case-insens.)
detector hunt AA:BB:CC:DD:EE:FF | hunt off (hunt auto-starts; bare hunt = off)
detector stream on|off                     (unsolicited events, default on)
```

Replies/events are compact JSON lines, firmware-terminated CRLF
(Arduino `println`), fixed field order:

- start: `{"ok":true,"cmd":"start"}` **then** a status line
- stop/clear: `{"ok":true,"cmd":"stop"|"clear"}` only
- filter / hunt-on: status line only
- hunt off: `{"ok":true,"cmd":"hunt","hunting":false}`
- stream: `{"ok":true,"cmd":"stream","stream":true|false}`
- errors: `{"ok":false,"error":"..."}` (usage / filter / hunt / stream)
- status: `{"running":bool,"mode":"full|fixed|stopped","channel":int,
  "filter":"high|med|low","count":int,"hunting":bool[,"huntMac":".."]}`
  (`huntMac` only while hunting; `count` is post-filter)
- list: `{"detections":[<detection>,...]}` newest first, post-filter
- detection: `{"mac","type","conf","rssi","peak","ch","ble","name",
  "vendor","seen","ageMs"}` (ch=0 for BLE; conf ∈ high/med/low)
- events: `{"ev":"detect"|"lost", ...detection}` on new/expired (60 s)
  detections only; `{"ev":"hunt","mac":"..","rssi":int}` ~4 Hz while the
  hunted MAC has been heard. Events are suppressed below the confidence
  filter and entirely when `stream off`; command replies never are.
- Phone API replies: `{"ok":true,"cmd":"sys.info"|"menu.*"|"files.*"|"cfg.*",...}`,
  errors `{"ok":false,"cmd":...,"error":...}`; menu stream events
  `{"ev":"menu",...}`. Free-form args base64; see docs/DETECTOR.md.
- Unknown commands get a non-JSON `ERROR: ...` line
  from the SimpleCLI error callback (`src/core/serial_commands/cli.cpp:25`).

Simulator assumptions where the repo doesn't pin behaviour down: blank
lines get no reply; extra positional args get the usage error (SimpleCLI
is an external lib — its exact arg-count/unknown-command wording isn't in
this tree, so only the `ERROR: ` prefix is faithful); scripted detections
that come due while stopped appear on the next start.

## Known issues found (reported, not fixed; some pinned by
## characterization tests marked KNOWN BUG)

Page (`webui-usb/index.html`):

1. `ok` replies are ignored (`handleLine`, :153-176): after **Stop** the
   status line still says "scanning (...)", after **Hunt off** it still
   says "hunting MAC", after **Clear** the count is stale — firmware
   sends only `{"ok":...}` for those (`detector_commands.cpp:71,84,102`)
   and the page never re-requests status.
2. Filter `<select>` is never synced from board status (:171-176): if the
   board filter is `high`, the select still shows "Med + High".
3. Page never sends `detector stream on` (connect sends only
   `detector status`, :246): if a previous terminal session set
   `stream off`, that static persists until reboot
   (`detector_commands.cpp:25`) and the page silently gets no events.
4. "Show all devices" is never disabled (`setUi`, :116-122): clicking it
   while connected starts a second connect/readLoop racing the first on
   the shared `device`/`epIn` globals.
5. Connect failure after open/claim drops `device` without
   `close()`/release (:247-250); read error disables UI but leaves
   `device`/endpoints set (:186,196). Retry behaviour on real hardware
   is unverified.
6. Hunt meter never decays: if hunt events stop (target gone, stream
   off, board stopped) the bar keeps its last value (:167-170).
7. `mac`/`conf`/`rssi`/`ch`/`seen` are interpolated into `innerHTML`
   unsanitised (:140-145), while name/vendor/type correctly use
   `textContent`. Firmware constrains those fields today; defence in
   depth only.
8. Receive buffer is unbounded if the board sends data with no newline
   (:188); malformed-JSON lines are silently dropped (:156) — see
   firmware issue 3 for how a real detection can become one.

Firmware:

1. **Stale hunt RSSI forever**: hunt events emit while `huntSeen`
   (ever heard since hunt was set) with no staleness check —
   `huntSeenMs` is recorded but never compared
   (`src/modules/detector/detector.cpp:587`, :59,78). Walk away from
   the target and the meter keeps streaming its last RSSI at 4 Hz.
   The simulator replicates this faithfully.
2. `parseMac` sscanf leniency (`detector.cpp:696-702`, verified against
   C `sscanf("%02x:...")`): `A:B:C:D:E:F`, `AA:BB:CC:DD:EE:FFjunk`,
   `-1:BB:...` (→ `FF:BB:...`) and `...:EE:100` (→ last octet `0x10`)
   all parse. Also `detector hunt OFF` fails — the hunt arg isn't
   lowercased unlike filter/stream/sub
   (`detector_commands.cpp:100` vs :56,88,116). Page sends lowercase,
   so this only bites terminal users.
3. `jsonEscape` (`detector.cpp:704-719`) passes non-ASCII bytes raw: an
   SSID/BLE name with invalid UTF-8 bytes produces a JSON line the
   page's `JSON.parse` rejects, silently dropping that detection.
4. Refresh sightings never stream (`detector.cpp:126`, detect only when
   new): page RSSI/`seen` for a known device stay stale until List.
   Likewise a `lost` suppressed by a raised filter
   (`detector.cpp:82-85`) or a `clear` from another client leaves a
   permanent stale row on the page until List; expiry/lost also only
   run while the detector task runs (:548-561,585), so stopped boards
   list arbitrarily old detections (growing `ageMs`).
5. Docs gap: `docs/DETECTOR.md` lists the commands but not the
   reply/event shapes, `ok`/`error` lines, bare-`detector`=status,
   `medium`/`all` aliases, or bare-`hunt`=off.
