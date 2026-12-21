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
import base64
import binascii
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
        # phone-page API state (menu mirror / files / cfg)
        self.menu_title = "Main Menu"
        self.menu_index = 0
        self.menu_active = True
        self.menu_running = ""
        self.menu_seq = 1
        self.menu_stream = False
        self._menu_events = []         # pending {"ev":"menu"} lines
        self.files = {
            "/bruce.conf": {"data": b'{\n  "wifiAp": {"ssid":"BruceNet"}\n}\n'},
            "/notes.txt": {"data": b"demo notes\n"},
            "/scripts": {"dir": True},
            "/scripts/hello.js": {"data": b'display.println("hello");\n'},
        }
        self._write_session = None
        self.cfg = {
            "bright": 100, "dimmerSet": 60, "tmz": -5.0, "dst": False,
            "clock24hr": True, "soundEnabled": 1, "soundVolume": 100,
            "wifiAtStartup": 0, "startupApp": "", "devMode": 0,
            "mainMenuStyle": 0, "priColor": 0xF800, "secColor": 0x07E0,
            "bgColor": 0, "themePath": "", "apSsid": "BruceNet",
            "apPwd": "brucenet", "webuiUser": "admin", "webuiPwd": "bruce",
            "wifi": {"HomeWiFi": "demo-password"}, "disabledMenus": [],
        }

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

    # ---- phone-page API (sys/menu/files/cfg), mirrors phone_commands.cpp ----
    MENUS = {
        "Main Menu": (0, ["WiFi", "Bluetooth", "RF", "Files", "Config"]),
        "WiFi": (1, ["Detector", "Sniffer", "Evil Portal", "Config", "Main Menu"]),
        "Bluetooth": (1, ["BLE Scan", "BLE Spam", "Main Menu"]),
        "RF": (1, ["SubGHz RX", "SubGHz TX", "Main Menu"]),
        "Files": (1, ["LittleFS", "SD Card", "Main Menu"]),
        "Config": (1, ["Display & UI", "WiFi Config", "Power Menu", "Back"]),
    }

    def _menu_obj(self, ev=False):
        typ, items = self.MENUS[self.menu_title]
        obj = {}
        if ev:
            obj["ev"] = "menu"
        obj.update({
            "seq": self.menu_seq, "type": typ, "title": self.menu_title,
            "index": self.menu_index if self.menu_active else -1,
            "active": self.menu_active, "running": self.menu_running,
            "options": [{"n": n, "label": label, "enabled": True,
                         "selected": False} for n, label in enumerate(items)],
        })
        return obj

    def _menu_changed(self):
        self.menu_seq += 1
        if self.menu_stream:
            self._menu_events.append(_dumps(self._menu_obj(ev=True)))

    def _menu_select(self, n):
        label = self.MENUS[self.menu_title][1][n]
        if label in ("Main Menu", "Back"):
            self.menu_title, self.menu_index = "Main Menu", 0
            self.menu_active, self.menu_running = True, ""
        elif label in self.MENUS:
            if self.running:
                self.running, self.mode, self.channel = False, "stopped", 0
            self.menu_title, self.menu_index = label, 0
            self.menu_active, self.menu_running = True, ""
        else:
            if self.running and label != "Detector":
                self.running, self.mode, self.channel = False, "stopped", 0
            self.menu_active, self.menu_running = False, label
            if label == "Detector":
                self.running, self.mode = True, "full"
                if self._started_at is None:
                    self._started_at = self.now_ms
        self._menu_changed()
        return label

    def _tool_blocks_detector(self):
        if (not self.menu_active and self.menu_running
                and self.menu_running != "Detector"):
            return [_dumps({"ok": False, "error": "tool running: %s "
                            "(back/home first)" % self.menu_running})]
        return None

    @staticmethod
    def _err(cmd, error):
        return [_dumps({"ok": False, "cmd": cmd, "error": error})]

    @staticmethod
    def _b64d(s, max_out=512):
        try:
            raw = base64.b64decode(s or "", validate=True)
        except (binascii.Error, ValueError):
            return None
        return raw if len(raw) <= max_out else None

    @classmethod
    def _b64s(cls, s, max_out=512):
        raw = cls._b64d(s, max_out)
        if raw is None or b"\x00" in raw:
            return None
        return raw.decode("utf-8", "replace")

    @staticmethod
    def _normalize(path):
        if len(path) > 240 or "\\" in path:
            return None
        parts = []
        for part in path.split("/"):
            if part == "..":
                if not parts:
                    return None
                parts.pop()
            elif part and part != ".":
                if len(part) > 64:
                    return None
                parts.append(part)
        return "/" + "/".join(parts)

    def _sys(self, tokens):
        sub = tokens[1].lower() if len(tokens) > 1 else "info"
        if sub == "reboot":
            self.running, self.mode, self.channel = False, "stopped", 0
            self.menu_title, self.menu_index = "Main Menu", 0
            self.menu_active, self.menu_running = True, ""
            self._menu_changed()
            return ['{"ok":true,"cmd":"sys.reboot"}'] + self._drain_menu_events()
        if sub not in ("info", ""):
            return self._err("sys", "sys info|reboot")
        used = sum(len(f.get("data", b"")) for f in self.files.values())
        return [_dumps({
            "ok": True, "cmd": "sys.info", "version": "dev",
            "commit": "Homebrew", "device": "ESP32-S3 DevkitC (demo)",
            "chip": "ESP32-S3", "chipRev": 2, "cores": 2, "cpuMHz": 240,
            "flash": 16777216, "heapTotal": 327680, "heapFree": 180000,
            "psramTotal": 8388608, "psramFree": 7000000, "dmaLargest": 90000,
            "uptimeMs": self.now_ms + 5000, "battery": None,
            "littlefs": {"mounted": True, "total": 10485760,
                         "used": used + 200000},
            "sd": {"mounted": False, "total": 0, "used": 0},
            "wifi": {"mode": "off", "ssid": "", "ip": "", "rssi": 0,
                     "mac": "AA:BB:CC:DD:EE:FF"},
            "detector": json.loads(self.status_json()),
            "webui": False, "ble": False,
            "menuActive": self.menu_active, "running": self.menu_running,
        })]

    def _drain_menu_events(self):
        out, self._menu_events = self._menu_events, []
        return out

    def _menu(self, tokens):
        sub = tokens[1].lower() if len(tokens) > 1 else "get"
        if sub in ("get", ""):
            return [_dumps(self._menu_obj())]
        if sub == "stream":
            a = tokens[2].lower() if len(tokens) > 2 else ""
            if a not in ("on", "off"):
                return self._err("menu.stream", "menu stream on|off")
            self.menu_stream = a == "on"
            return [_dumps({"ok": True, "cmd": "menu.stream",
                            "stream": self.menu_stream})]
        if sub in ("up", "down"):
            if self.menu_active:
                n = len(self.MENUS[self.menu_title][1])
                self.menu_index = (self.menu_index +
                                   (-1 if sub == "up" else 1)) % n
                self._menu_changed()
            return [_dumps({"ok": True, "cmd": "menu." + sub})] + \
                self._drain_menu_events()
        if sub in ("back", "home"):
            if self.menu_running == "Detector":
                self.running, self.mode, self.channel = False, "stopped", 0
            self.menu_title, self.menu_index = "Main Menu", 0
            self.menu_active, self.menu_running = True, ""
            self._menu_changed()
            return [_dumps({"ok": True, "cmd": "menu." + sub})] + \
                self._drain_menu_events()
        if sub in ("goto", "select"):
            if len(tokens) < 3:
                if sub == "goto":
                    return self._err("menu.goto", "menu goto <n> [seq]")
                if self.menu_active:
                    self._menu_select(self.menu_index)
                return ['{"ok":true,"cmd":"menu.select"}'] + \
                    self._drain_menu_events()
            try:
                n = int(tokens[2])
            except ValueError:
                n = -1
            if not self.menu_active:
                return self._err("menu." + sub, "no active menu (tool "
                                 "running: %s)" % self.menu_running)
            if len(tokens) > 3 and tokens[3] != str(self.menu_seq):
                return self._err("menu." + sub, "stale seq, menu changed")
            items = self.MENUS[self.menu_title][1]
            if not (0 <= n < len(items)):
                return self._err("menu." + sub,
                                 "index out of range or disabled")
            if sub == "goto":
                self.menu_index = n
                self._menu_changed()
                return [_dumps({"ok": True, "cmd": "menu.goto", "n": n})] + \
                    self._drain_menu_events()
            label = self._menu_select(n)
            return [_dumps({"ok": True, "cmd": "menu.select", "n": n,
                            "label": label})] + self._drain_menu_events()
        return self._err("menu", "menu get|up|down|select [n [seq]]|back|"
                         "home|goto <n> [seq]|stream on|off")

    def _is_dir(self, path):
        return path == "/" or self.files.get(path, {}).get("dir") or \
            any(k.startswith(path + "/") for k in self.files)

    def _files(self, tokens):
        sub = tokens[1].lower() if len(tokens) > 1 else "list"
        cmd = "files." + sub
        arg = lambda i: tokens[i] if len(tokens) > i else ""  # noqa: E731
        if sub == "write_chunk":
            if not self._write_session:
                return self._err(cmd, "no write session")
            data = self._b64d(arg(2), 384)
            if data is None:
                return self._err(cmd, "bad base64 or chunk >384B")
            s = self._write_session
            if s["written"] + len(data) > s["total"]:
                return self._err(cmd, "chunk exceeds declared total")
            s["chunks"].append(data)
            s["written"] += len(data)
            return [_dumps({"ok": True, "cmd": cmd, "written": s["written"]})]
        if sub in ("write_end", "write_abort"):
            if not self._write_session:
                return self._err(cmd, "no write session")
            s, self._write_session = self._write_session, None
            if sub == "write_abort":
                self.files.pop(s["path"], None)
                return [_dumps({"ok": True, "cmd": cmd, "path": s["path"]})]
            if s["written"] != s["total"]:
                return self._err(cmd, "incomplete: %d bytes, file kept"
                                 % s["written"])
            self.files[s["path"]] = {"data": b"".join(s["chunks"])}
            return [_dumps({"ok": True, "cmd": cmd, "path": s["path"],
                            "size": s["written"]})]
        fs = arg(2).lower()
        if fs == "sd":
            return self._err(cmd, "sd not mounted")
        if fs != "littlefs":
            return self._err(cmd, "fs must be littlefs|sd")
        raw = self._b64s(arg(3), 240)
        if raw is None:
            return self._err(cmd, "bad base64 path")
        path = self._normalize(raw)
        if path is None:
            return self._err(cmd, "path escapes root or invalid")
        if sub in ("mkdir", "delete", "rename", "write", "write_begin") \
                and not self.menu_active and self.menu_running:
            return self._err(cmd, "tool running (%s), writes refused"
                             % self.menu_running)
        if path == "/" and sub not in ("list", "stat"):
            return self._err(cmd, "refusing operation on /")
        if sub == "list":
            if not self._is_dir(path):
                return self._err(cmd, "not a directory: " + path)
            prefix = "/" if path == "/" else path + "/"
            seen = {}
            for p, f in self.files.items():
                if not p.startswith(prefix) or p == path:
                    continue
                rest = p[len(prefix):]
                name = rest.split("/")[0]
                if name not in seen:
                    seen[name] = {"name": name,
                                  "dir": "/" in rest or bool(f.get("dir")),
                                  "size": len(f.get("data", b""))}
            return [_dumps({"ok": True, "cmd": cmd, "fs": fs, "path": path,
                            "entries": list(seen.values()),
                            "truncated": False})]
        if sub == "stat":
            if path != "/" and path not in self.files \
                    and not self._is_dir(path):
                return self._err(cmd, "not found: " + path)
            f = self.files.get(path, {})
            return [_dumps({"ok": True, "cmd": cmd, "fs": fs, "path": path,
                            "dir": bool(self._is_dir(path)),
                            "size": len(f.get("data", b""))})]
        if sub == "mkdir":
            if path in self.files:
                return self._err(cmd, "already exists: " + path)
            self.files[path] = {"dir": True}
            return [_dumps({"ok": True, "cmd": cmd, "path": path})]
        if sub == "delete":
            if path not in self.files and not self._is_dir(path):
                return self._err(cmd, "not found: " + path)
            for p in [p for p in self.files
                      if p == path or p.startswith(path + "/")]:
                del self.files[p]
            return [_dumps({"ok": True, "cmd": cmd, "path": path})]
        if sub == "rename":
            raw2 = self._b64s(arg(4), 240)
            if raw2 is None:
                return self._err(cmd, "bad base64 path")
            np = self._normalize(raw2)
            if not np or np == "/":
                return self._err(cmd, "path escapes root or invalid")
            if path not in self.files:
                return self._err(cmd, "not found: " + path)
            if np in self.files:
                return self._err(cmd, "target exists: " + np)
            for p in [p for p in self.files
                      if p == path or p.startswith(path + "/")]:
                self.files[np + p[len(path):]] = self.files.pop(p)
            return [_dumps({"ok": True, "cmd": cmd, "path": np})]
        if sub == "read":
            f = self.files.get(path)
            if not f or "data" not in f:
                return self._err(cmd, "not a file: " + path)
            try:
                offset, length = int(arg(4) or 0), int(arg(5) or 384)
            except ValueError:
                offset, length = -1, 0
            if offset < 0 or not (0 < length <= 384):
                return self._err(cmd, "offset>=0, 1<=len<=384")
            data = f["data"][offset:offset + length]
            return [_dumps({"ok": True, "cmd": cmd, "path": path,
                            "offset": offset, "size": len(f["data"]),
                            "eof": offset + len(data) >= len(f["data"]),
                            "data": base64.b64encode(data).decode()})]
        if sub == "write":
            data = self._b64d(arg(4), 384)
            if data is None:
                return self._err(cmd, "bad base64 or data >384B")
            self.files[path] = {"data": data}
            return [_dumps({"ok": True, "cmd": cmd, "path": path,
                            "size": len(data)})]
        if sub == "write_begin":
            if self._write_session:
                return self._err(cmd, "write session already open")
            try:
                total = int(arg(4))
            except ValueError:
                total = -1
            if not (0 <= total <= 4194304):
                return self._err(cmd, "total 0..4194304")
            self._write_session = {"path": path, "total": total,
                                   "written": 0, "chunks": []}
            return [_dumps({"ok": True, "cmd": cmd, "path": path,
                            "total": total})]
        return self._err("files", "files list|stat|mkdir|delete|rename|"
                         "read|write|write_begin|write_chunk|write_end|"
                         "write_abort")

    def _cfg_obj(self, full):
        c = self.cfg
        red = lambda p: p if full else ("***" if p else "")  # noqa: E731
        return {"ok": True, "cmd": "cfg.get", "full": bool(full),
                "bright": c["bright"], "dimmerSet": c["dimmerSet"],
                "tmz": c["tmz"], "dst": c["dst"], "clock24hr": c["clock24hr"],
                "soundEnabled": c["soundEnabled"],
                "soundVolume": c["soundVolume"],
                "wifiAtStartup": c["wifiAtStartup"],
                "startupApp": c["startupApp"], "devMode": c["devMode"],
                "mainMenuStyle": c["mainMenuStyle"],
                "priColor": c["priColor"], "secColor": c["secColor"],
                "bgColor": c["bgColor"], "themePath": c["themePath"],
                "wifiAp": {"ssid": c["apSsid"], "pwd": red(c["apPwd"])},
                "webUI": {"user": c["webuiUser"], "pwd": red(c["webuiPwd"])},
                "wifi": [{"ssid": s, "pwd": red(p)}
                         for s, p in c["wifi"].items()],
                "disabledMenus": c["disabledMenus"]}

    def _cfg(self, tokens):
        sub = tokens[1].lower() if len(tokens) > 1 else "get"
        cmd = "cfg." + sub
        arg = lambda i: tokens[i] if len(tokens) > i else ""  # noqa: E731
        c = self.cfg
        if sub in ("get", ""):
            if arg(2).lower() not in ("", "full"):
                return self._err("cfg.get", "cfg get [full]")
            return [_dumps(self._cfg_obj(arg(2).lower() == "full"))]
        if sub == "set":
            key, v = arg(2), self._b64s(arg(3), 256)
            if v is None:
                return self._err("cfg.set", "bad base64 value")
            num = {"bright": (0, 100), "dimmerSet": (0, 60),
                   "soundVolume": (0, 100), "mainMenuStyle": (0, 1)}
            boolean = ["dst", "clock24hr", "soundEnabled", "wifiAtStartup",
                       "devMode"]
            if key in num:
                try:
                    n = int(v, 0)
                except ValueError:
                    n = -1
                if not (num[key][0] <= n <= num[key][1]):
                    return self._err("cfg.set",
                                     "unknown key or bad value: " + key)
                c[key] = n
            elif key in boolean:
                if v.lower() not in ("true", "false", "1", "0", "on", "off"):
                    return self._err("cfg.set",
                                     "unknown key or bad value: " + key)
                bv = v.lower() in ("true", "1", "on")
                c[key] = (1 if bv else 0) if key in (
                    "soundEnabled", "wifiAtStartup", "devMode") else bv
            elif key == "tmz":
                try:
                    f = float(v)
                except ValueError:
                    f = 99
                if not (-12 <= f <= 14):
                    return self._err("cfg.set", "tmz -12..14")
                c["tmz"] = f
            elif key == "startupApp":
                if v and v not in ("WebUI", "Clock", "Sniffer", "Wardriving"):
                    return self._err("cfg.set", "unknown startupApp "
                                     "(empty = main menu)")
                c["startupApp"] = v
            elif key == "themePath":
                c["themePath"] = v
            elif key in ("priColor", "secColor", "bgColor"):
                try:
                    n = int(v, 0)
                except ValueError:
                    n = -1
                if not (0 <= n <= 65535):
                    return self._err("cfg.set", key + " 0..65535 (RGB565)")
                c[key] = n
            elif key == "disabledMenus":
                c["disabledMenus"] = [s.strip() for s in v.split(",")
                                      if s.strip()] if v else []
            else:
                return self._err("cfg.set", "unknown key or bad value: " + key)
            return [_dumps({"ok": True, "cmd": "cfg.set", "key": key})]
        if sub == "wifi_list":
            full = arg(2).lower() == "full"
            return [_dumps({"ok": True, "cmd": cmd, "wifi": [
                {"ssid": s, "pwd": p if full else ("***" if p else "")}
                for s, p in c["wifi"].items()]})]
        if sub in ("wifi_add", "wifi_remove", "ap", "webui"):
            x = self._b64s(arg(2), 128)
            y = "" if sub == "wifi_remove" else self._b64s(arg(3), 128)
            if x is None:
                return self._err(cmd, "bad base64 arg1")
            if y is None:
                return self._err(cmd, "bad base64 arg2")
            if sub == "wifi_add":
                if not x or len(x) > 32:
                    return self._err(cmd, "SSID 1..32 chars")
                if len(y) > 63:
                    return self._err(cmd, "password <=63 chars")
                c["wifi"][x] = y
            elif sub == "wifi_remove":
                if x not in c["wifi"]:
                    return self._err(cmd, "unknown SSID")
                del c["wifi"][x]
            elif sub == "ap":
                if not x or len(x) > 32:
                    return self._err(cmd, "SSID 1..32 chars")
                if not (8 <= len(y) <= 63):
                    return self._err(cmd, "AP password 8..63 chars")
                c["apSsid"], c["apPwd"] = x, y
            else:
                if not x or len(x) > 32:
                    return self._err(cmd, "user 1..32 chars")
                if not y or len(y) > 63:
                    return self._err(cmd, "password 1..63 chars")
                c["webuiUser"], c["webuiPwd"] = x, y
            return [_dumps({"ok": True, "cmd": cmd})]
        if sub == "colors":
            try:
                pri, sec, bg = (int(arg(i)) for i in (2, 3, 4))
            except ValueError:
                pri = sec = bg = -1
            if not all(0 <= n <= 65535 for n in (pri, sec, bg)):
                return self._err(cmd, "cfg colors <pri565> <sec565> <bg565>")
            c["priColor"], c["secColor"], c["bgColor"] = pri, sec, bg
            return [_dumps({"ok": True, "cmd": cmd})]
        return self._err("cfg", "cfg get [full]|set <key> <b64>|wifi_list "
                         "[full]|wifi_add|wifi_remove|ap|webui|colors")

    # ---- command handling (detector_commands.cpp detectorCallback) ----
    def handle_line(self, line):
        """One command line in -> list of reply lines (no terminators)."""
        line = line.strip("\r\n")
        if not line.strip():
            return []   # assumption: blank line, no reply (see README)
        tokens = line.split()
        head = tokens[0].lower()
        if head == "sys":
            return self._sys(tokens)
        if head == "menu":
            return self._menu(tokens)
        if head == "files":
            return self._files(tokens)
        if head == "cfg" or (head == "settings" and len(tokens) > 1 and
                             tokens[1].lower() in (
                                 "get", "set", "wifi_list", "wifi_add",
                                 "wifi_remove", "ap", "webui", "colors")):
            return self._cfg(tokens)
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
            blocked = self._tool_blocks_detector()
            if blocked:
                return blocked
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
            if not self.running:
                blocked = self._tool_blocks_detector()
                if blocked:
                    return blocked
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
