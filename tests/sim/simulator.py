#!/usr/bin/env python3
"""Board simulator for the Bruce detector serial JSON protocol.

Stdlib only. Speaks the exact protocol implemented in
  src/core/serial_commands/detector_commands.cpp
  src/modules/detector/detector.cpp  (detectionJson/statusJson/listJson)

Transport: newline-terminated ASCII commands in, JSON lines out.
Firmware output goes through Arduino Print::println(), i.e. CRLF line
endings, so the CLI defaults to CRLF (--lf for LF only). Commands may end
in LF or CRLF (firmware reads until '\\n'; the callback trims sub/arg).

Usage:
  ./simulator.py                  # stdio: type `detector start`, watch JSON
  ./simulator.py --pty            # prints a pty slave path on stderr;
                                  # open it like a serial port (115200 8N1)
  ./simulator.py --scenario s.json --tick-ms 50

Scripted detections appear (detect events) after `detector start`, refresh
silently, expire with `lost` events, and feed hunt RSSI while hunted.
The class API (BoardSimulator.handle_line / advance) is deterministic and
is what the tests drive; the CLI advances virtual time in real time.
"""
import argparse
import json
import os
import re
import select
import sys
import time

CONF_ORDER = {"low": 0, "med": 1, "high": 2}
# detector_types.h detectionTypeName()
TYPE_NAMES = [
    "UNKNOWN", "FLOCK", "AXON", "META", "SKIMMER", "RAVEN", "AIRTAG",
    "DRONE", "ALPR", "CAMERA", "SAMSUNG_TAG", "GOOGLE_TAG", "TILE",
    "RING", "DEAUTH", "EVIL TWIN", "IBEACON", "HACKER", "LORAWAN",
    "MY ALERT", "LISTENER",
]
CHANNELS = list(range(1, 14))          # detector.cpp CHANNELS, 250 ms dwell
DWELL_MS = 250
EXPIRY_MS = 60000
HUNT_PERIOD_MS = 250                   # ~4 Hz
MAX_DETECTIONS = 128

USAGE_ERROR = ('{"ok":false,"error":"detector start|stop|status|list|clear|'
               'filter <high|med|low>|hunt <mac|off>|stream <on|off>"}')

DEFAULT_SCENARIO = {
    "detections": [
        {"atMs": 0,    "mac": "B8:27:EB:11:22:33", "type": "FLOCK",
         "conf": "high", "rssi": -58, "ch": 6, "ble": False,
         "name": "Flock-1234", "vendor": "Flock Safety"},
        {"atMs": 400,  "mac": "7C:2F:80:44:55:66", "type": "AIRTAG",
         "conf": "med", "rssi": -71, "ch": 0, "ble": True,
         "name": "", "vendor": "Apple"},
        {"atMs": 900,  "mac": "00:11:22:77:88:99", "type": "CAMERA",
         "conf": "low", "rssi": -80, "ch": 11, "ble": False,
         "name": "cam \"front\" \\ é", "vendor": "Generic OUI"},
        {"atMs": 1500, "mac": "00:25:DF:AA:BB:CC", "type": "AXON",
         "conf": "high", "rssi": -64, "ch": 0, "ble": True,
         "name": "Axon Body 3", "vendor": "Axon"},
        {"atMs": 2200, "mac": "DE:AD:BE:EF:00:01", "type": "HACKER",
         "conf": "med", "rssi": -77, "ch": 1, "ble": False,
         "name": "pwnagotchi", "vendor": "", "lostAfterMs": 20000},
    ]
}


def parse_mac_sscanf(s):
    """Replicate DetectorEngine::parseMac (detector.cpp): sscanf
    "%02x:%02x:%02x:%02x:%02x:%02x" == 6, each value truncated to uint8.

    That is more lenient than a strict MAC parser: 1-digit groups,
    a leading sign, and trailing garbage after a 2-digit group all pass
    (e.g. "A:B:C:D:E:F", "-1:BB:CC:DD:EE:FF" -> FF:..., "...:EE:100"
    -> last octet 0x10). Returns uppercase "AA:BB:..." or None.
    """
    groups = []
    rest = s
    for i in range(6):
        m = re.match(r"\s*([+-]?[0-9a-fA-F]{1,2})", rest)
        if not m:
            return None
        # %02x field width counts the sign: "-1" fits, "-12" reads "-1"
        # then the next literal ':' fails against '2'.
        token = m.group(1)
        if token[0] in "+-" and len(token) > 2:
            token = token[:2]
        groups.append(int(token, 16) & 0xFF)
        rest = rest[m.start(1) + len(token):]
        if i < 5:
            if not rest.startswith(":"):
                return None
            rest = rest[1:]
    return ":".join("%02X" % g for g in groups)


def _dumps(obj):
    # Firmware builds compact JSON by string concatenation, fixed field
    # order; dicts preserve insertion order, separators match (no spaces).
    # ensure_ascii=False: firmware jsonEscape passes non-ASCII bytes raw.
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


class BoardSimulator:
    def __init__(self, scenario=None):
        scenario = DEFAULT_SCENARIO if scenario is None else scenario
        self._script = [dict(d) for d in scenario.get("detections", [])]
        self.now_ms = 0
        self.running = False
        self.mode = "stopped"          # stopped | full | fixed (fixed: menu only)
        self.channel = 0
        self.filter = "med"            # detector.h default MED_CONF
        self.stream = True             # detector_commands.cpp default on
        self.hunting = False
        self.hunt_mac = None
        self._hunt_seen = False        # ever heard since hunt() (see advance)
        self._hunt_rssi = -127
        self._store = {}               # (mac, type) -> detection dict
        self._started_at = None        # virtual ms of first start (script t0)
        self._chan_idx = 0
        self._last_hop = 0
        self._last_hunt_emit = -HUNT_PERIOD_MS
        self._emitted = set()          # script indexes currently "present"

    # ---- JSON shapes (field order exactly as firmware) ----
    def _detection_obj(self, d):
        return {
            "mac": d["mac"], "type": d["type"], "conf": d["conf"],
            "rssi": int(d["rssi"]), "peak": int(d["peak"]),
            "ch": int(d["ch"]), "ble": bool(d["ble"]),
            "name": d.get("name", ""), "vendor": d.get("vendor", ""),
            "seen": int(d["seen"]),
            "ageMs": max(0, self.now_ms - d["lastSeenMs"]),
        }

    def status_json(self):
        obj = {
            "running": self.running, "mode": self.mode,
            "channel": self.channel, "filter": self.filter,
            "count": sum(1 for d in self._store.values()
                         if CONF_ORDER[d["conf"]] >= CONF_ORDER[self.filter]),
            "hunting": self.hunting,
        }
        if self.hunting:
            obj["huntMac"] = self.hunt_mac
        return _dumps(obj)

    def list_json(self):
        snap = [d for d in self._store.values()
                if CONF_ORDER[d["conf"]] >= CONF_ORDER[self.filter]]
        snap.sort(key=lambda d: d["lastSeenMs"], reverse=True)  # newest first
        return _dumps({"detections": [self._detection_obj(d) for d in snap]})

    def _event(self, ev, d):
        # fireEvent(): suppressed below the confidence filter; the serial
        # callback additionally gates everything on streamEvents.
        if not self.stream or CONF_ORDER[d["conf"]] < CONF_ORDER[self.filter]:
            return None
        obj = {"ev": ev}
        obj.update(self._detection_obj(d))
        return _dumps(obj)

    # ---- scripted radio environment ----
    def inject(self, det):
        """Insert/refresh one detection now (upsert). Returns event lines."""
        key = (det["mac"].upper(), det["type"])
        lines = []
        if key in self._store:
            d = self._store[key]
            d["rssi"] = (d["rssi"] * 3 + det["rssi"]) // 4   # smoothing
            d["peak"] = max(d["peak"], det["rssi"])
            d["lastSeenMs"] = self.now_ms
            d["seen"] += 1
            if det.get("ch"):
                d["ch"] = det["ch"]
            if det.get("name"):
                d["name"] = det["name"]
            if det.get("vendor"):
                d["vendor"] = det["vendor"]
            if CONF_ORDER[det["conf"]] > CONF_ORDER[d["conf"]]:
                d["conf"] = det["conf"]
        else:
            if len(self._store) >= MAX_DETECTIONS:
                victim = min(self._store.values(),
                             key=lambda d: (CONF_ORDER[d["conf"]],
                                            d["lastSeenMs"]))
                del self._store[(victim["mac"], victim["type"])]
            d = dict(det, mac=key[0], peak=det["rssi"], seen=1,
                     firstSeenMs=self.now_ms, lastSeenMs=self.now_ms)
            self._store[key] = d
            ev = self._event("detect", d)
            if ev:
                lines.append(ev)
        if self.hunting and d["mac"] == self.hunt_mac:
            self._hunt_seen = True
            self._hunt_rssi = d["rssi"]
        return lines

    def advance(self, ms):
        """Advance virtual time; returns unsolicited event lines due."""
        lines = []
        target = self.now_ms + ms
        # Step in 10 ms slices like detectorTaskFn's vTaskDelay(10).
        while self.now_ms < target:
            self.now_ms = min(target, self.now_ms + 10)
            if not self.running:
                continue
            if self.now_ms - self._last_hop >= DWELL_MS:
                self._last_hop = self.now_ms
                self.channel = CHANNELS[self._chan_idx % len(CHANNELS)]
                self._chan_idx += 1
            lines += self._script_step()
            lines += self._expire_step()
            # Hunt: firmware emits while huntSeen (ever heard since hunt
            # was set) with no staleness check on huntSeenMs -- replicated
            # faithfully; see README "known issues".
            if (self.hunting and self._hunt_seen and self.stream
                    and self.now_ms - self._last_hunt_emit >= HUNT_PERIOD_MS):
                self._last_hunt_emit = self.now_ms
                lines.append(_dumps({"ev": "hunt", "mac": self.hunt_mac,
                                     "rssi": int(self._hunt_rssi)}))
        return lines

    def _script_step(self):
        lines = []
        if self._started_at is None:
            return lines
        elapsed = self.now_ms - self._started_at
        for i, s in enumerate(self._script):
            due = s.get("atMs", 0)
            lost_at = due + s["lostAfterMs"] if "lostAfterMs" in s else None
            if elapsed < due or (lost_at is not None and elapsed >= lost_at):
                if i in self._emitted and lost_at is not None and elapsed >= lost_at:
                    # Stop refreshing; back-date so expiry fires now, as
                    # the firmware's 60 s expiry would eventually do.
                    key = (s["mac"].upper(), s["type"])
                    if key in self._store:
                        self._store[key]["lastSeenMs"] = self.now_ms - EXPIRY_MS - 1
                    self._emitted.discard(i)
                continue
            key = (s["mac"].upper(), s["type"])
            if i not in self._emitted or key not in self._store:
                # New, or re-detected after `detector clear`.
                walk = s.get("rssiWalk")
                det = dict(s)
                if walk:
                    det["rssi"] = walk[(elapsed // 1000) % len(walk)]
                lines += self.inject(det)
                self._emitted.add(i)
            elif elapsed % 5000 < 10:
                lines += self.inject(dict(s))   # silent refresh, no event
        if self.hunting:  # ongoing radio observations of a present target
            for d in self._store.values():
                if d["mac"] == self.hunt_mac:
                    self._hunt_seen = True
                    self._hunt_rssi = d["rssi"]
        return lines

    def _expire_step(self):
        lines = []
        for key, d in list(self._store.items()):
            if self.now_ms - d["lastSeenMs"] > EXPIRY_MS:
                del self._store[key]
                ev = self._event("lost", d)
                if ev:
                    lines.append(ev)
        return lines

    # ---- command handling (detector_commands.cpp detectorCallback) ----
    def handle_line(self, line):
        """One command line in -> list of reply lines (no terminators)."""
        line = line.strip("\r\n")
        if not line.strip():
            return []   # assumption: blank line, no reply (see README)
        tokens = line.split()
        if tokens[0] != "detector":
            # SimpleCLI error path (cli.cpp) is non-JSON "ERROR: ..." --
            # exact wording comes from the external SimpleCLI lib, so
            # only the prefix is faithful here.
            return ['ERROR: unknown command "%s"' % tokens[0]]
        if len(tokens) > 3:
            # Unverified against SimpleCLI (external lib): extra positionals
            # most likely error there. We answer with the usage error.
            return [USAGE_ERROR]
        sub = tokens[1].lower() if len(tokens) > 1 else "status"  # addPosArg default
        arg = tokens[2] if len(tokens) > 2 else ""

        if sub == "start":
            self.running = True
            self.mode = "full"
            if self._started_at is None:
                self._started_at = self.now_ms
                self._last_hop = self.now_ms - DWELL_MS
            return ['{"ok":true,"cmd":"start"}', self.status_json()]
        if sub == "stop":
            self.running = False
            self.mode = "stopped"
            self.channel = 0
            return ['{"ok":true,"cmd":"stop"}']
        if sub in ("status", ""):
            return [self.status_json()]
        if sub == "list":
            return [self.list_json()]
        if sub == "clear":
            self._store.clear()
            return ['{"ok":true,"cmd":"clear"}']
        if sub == "filter":
            a = arg.lower()
            if a == "high":
                self.filter = "high"
            elif a in ("med", "medium"):
                self.filter = "med"
            elif a in ("low", "all"):
                self.filter = "low"
            else:
                return ['{"ok":false,"error":"filter high|med|low"}']
            return [self.status_json()]
        if sub == "hunt":
            # NOTE: firmware does NOT lowercase arg here (unlike filter/
            # stream), so "hunt OFF" falls through to parseMac and fails.
            if arg in ("off", ""):
                self.hunting = False
                self.hunt_mac = None
                self._hunt_seen = False
                return ['{"ok":true,"cmd":"hunt","hunting":false}']
            mac = parse_mac_sscanf(arg)
            if mac is None:
                return ['{"ok":false,"error":"hunt AA:BB:CC:DD:EE:FF|off"}']
            self.hunting = True
            self.hunt_mac = mac
            self._hunt_seen = False  # set by the next observation (noteHunt)
            if not self.running:    # hunt auto-starts the detector
                self.handle_line("detector start")
            return [self.status_json()]
        if sub == "stream":
            a = arg.lower()
            if a == "on":
                self.stream = True
            elif a == "off":
                self.stream = False
            else:
                return ['{"ok":false,"error":"stream on|off"}']
            return ['{"ok":true,"cmd":"stream","stream":%s}'
                    % ("true" if self.stream else "false")]
        return [USAGE_ERROR]


def serve(sim, rfd, wfile, eol, tick_ms):
    buf = b""
    last = time.monotonic()
    while True:
        r, _, _ = select.select([rfd], [], [], tick_ms / 1000.0)
        now = time.monotonic()
        for line in sim.advance(int((now - last) * 1000)):
            wfile.write(line.encode() + eol)
        last = now
        if r:
            chunk = os.read(rfd, 4096)
            if not chunk:
                return
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                for line in sim.handle_line(raw.decode("utf-8", "replace")):
                    wfile.write(line.encode() + eol)
        wfile.flush()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--pty", action="store_true",
                    help="serve on a pty; slave path printed to stderr")
    ap.add_argument("--lf", action="store_true",
                    help="LF line endings instead of firmware CRLF")
    ap.add_argument("--scenario", help="JSON scenario file (see README)")
    ap.add_argument("--no-script", action="store_true",
                    help="no scripted detections")
    ap.add_argument("--tick-ms", type=int, default=25)
    args = ap.parse_args(argv)

    scenario = {"detections": []} if args.no_script else None
    if args.scenario:
        with open(args.scenario) as f:
            scenario = json.load(f)
    sim = BoardSimulator(scenario)
    eol = b"\n" if args.lf else b"\r\n"
    try:
        if args.pty:
            import tty
            master, slave = os.openpty()
            tty.setraw(slave)
            print(os.ttyname(slave), file=sys.stderr, flush=True)
            with os.fdopen(master, "wb", buffering=0) as w:
                serve(sim, master, w, eol, args.tick_ms)
        else:
            serve(sim, sys.stdin.fileno(), sys.stdout.buffer, eol,
                  args.tick_ms)
    except (KeyboardInterrupt, BrokenPipeError, OSError):
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
