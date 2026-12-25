#!/usr/bin/env python3
"""Protocol conformance: simulator + page + docs vs firmware source.

Field names/order, reply templates, subcommands, conf/mode/type vocab are
extracted from the C++ sources at test time, so firmware drift breaks
these tests instead of silently desyncing the simulator or the page.
"""
import json
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simulator import BoardSimulator, TYPE_NAMES  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def _blank_noncode(src):
    """Blank comments/string/char literals (same length) for brace counting."""
    out = list(src)
    i, n = 0, len(src)
    while i < n:
        two = src[i:i + 2]
        if two == "//":
            j = src.find("\n", i)
            j = n if j < 0 else j
        elif two == "/*":
            j = src.find("*/", i)
            j = n if j < 0 else j + 2
        elif src[i] in "\"'":
            q, j = src[i], i + 1
            while j < n and src[j] != q:
                j += 2 if src[j] == "\\" else 1
            j = min(n, j + 1)
        else:
            i += 1
            continue
        for k in range(i, j):
            if out[k] != "\n":
                out[k] = " "
        i = j
    return "".join(out)


def function_body(src, signature):
    i = src.index(signature)
    j = src.index("{", i)
    blanked = _blank_noncode(src)
    depth = 0
    for k in range(j, len(src)):
        depth += {"{": 1, "}": -1}.get(blanked[k], 0)
        if depth == 0:
            return src[j:k + 1]
    raise AssertionError("unbalanced braces after " + signature)


def json_keys_in_order(body):
    """Keys from escaped JSON fragments like \\"mac\\": in C++ strings."""
    keys = []
    for m in re.finditer(r'\\"([A-Za-z][A-Za-z0-9]*)\\":', body):
        if m.group(1) not in keys:
            keys.append(m.group(1))
    return keys


DET_CPP = read("src/modules/detector/detector.cpp")
DET_H = read("src/modules/detector/detector.h")
TYPES_H = read("src/modules/detector/detector_types.h")
CMD_CPP = read("src/core/serial_commands/detector_commands.cpp")
PHONE_CPP = read("src/core/serial_commands/phone_commands.cpp")
CRACK_CPP = read("src/modules/wifi/crack_capture.cpp")
SNAP_CPP = read("src/core/menu_snapshot.cpp")
DOCS = read("docs/DETECTOR.md")
# The page's JS now lives in an external, deferred app.js; index.html keeps only
# markup. Concatenate both so JS-content checks below see the behaviour and markup
# checks see the HTML (the two halves don't overlap).
PAGE = read("webui-usb/index.html") + "\n" + read("webui-usb/app.js")

DET = {"mac": "AA:BB:CC:DD:EE:FF", "type": "FLOCK", "conf": "high",
       "rssi": -60, "ch": 6, "ble": False, "name": "x", "vendor": "y"}


def started_sim():
    s = BoardSimulator({"detections": []})
    s.handle_line("detector start")
    s.inject(DET)
    s.handle_line("detector hunt AA:BB:CC:DD:EE:FF")
    return s


class TestFirmwareSchemas(unittest.TestCase):
    def test_detection_fields_order_and_types(self):
        body = function_body(DET_CPP, "DetectorEngine::detectionJson")
        fw_keys = json_keys_in_order(body)
        s = started_sim()
        d = json.loads(s.handle_line("detector list")[0])["detections"][0]
        # rid is conditional (only Remote ID drones carry it).
        self.assertEqual(fw_keys[-1], "rid")
        self.assertIn('if (d.rid.valid) j += ",\\"rid\\":', body)
        self.assertEqual(list(d.keys()), fw_keys[:-1])
        for k in ("mac", "type", "conf", "name", "vendor"):
            self.assertIsInstance(d[k], str, k)
        for k in ("rssi", "peak", "ch", "seen", "ageMs"):
            self.assertIsInstance(d[k], int, k)
        self.assertIsInstance(d["ble"], bool)

    def test_remote_id_fields(self):
        body = function_body(DET_CPP, "remoteIdJson")
        fw_keys = json_keys_in_order(body)
        sim = BoardSimulator()  # default scenario includes a RID drone
        sim.handle_line("detector start")
        sim.advance(3000)
        dets = json.loads(sim.handle_line("detector list")[0])["detections"]
        drone = [d for d in dets if d["type"] == "DRONE"][0]
        self.assertEqual(list(drone["rid"].keys()), fw_keys)
        self.assertEqual(drone["rid"]["id"], "1581F5FKD229400QZ0F7")
        self.assertAlmostEqual(drone["rid"]["lat"], 40.7484405)
        self.assertAlmostEqual(drone["rid"]["opLat"], 40.7479)
        # Non-drone detections carry no rid key.
        self.assertTrue(all("rid" not in d for d in dets if d["type"] != "DRONE"))

    def test_status_fields_order_and_types(self):
        body = function_body(DET_CPP, "DetectorEngine::statusJson")
        fw_keys = json_keys_in_order(body)
        st = json.loads(started_sim().handle_line("detector status")[0])
        self.assertEqual(list(st.keys()), fw_keys)   # hunting -> huntMac
        self.assertIsInstance(st["running"], bool)
        self.assertIsInstance(st["hunting"], bool)
        for k in ("channel", "count"):
            self.assertIsInstance(st[k], int, k)
        # huntMac is conditional in firmware: absent when not hunting.
        s = BoardSimulator({"detections": []})
        st2 = json.loads(s.handle_line("detector status")[0])
        self.assertEqual(list(st2.keys()), [k for k in fw_keys if k != "huntMac"])
        self.assertIn('if (_huntActive) j += ",\\"huntMac\\"', body)

    def test_status_radio_verdict(self):
        body = function_body(DET_CPP, "String radioVerdictJson")
        for s in (started_sim(), BoardSimulator({"detections": []})):
            radio = json.loads(s.handle_line("detector status")[0])["radio"]
            self.assertEqual(list(radio.keys()), json_keys_in_order(body))
            self.assertIn(radio["canRun"], ("both", "either", "wifi", "ble", "neither"))
            self.assertIsInstance(radio["dmaLargest"], int)
        # Status is polled: it must use the read-only query, never a gate that
        # can hand memory over or tear a radio down.
        self.assertIn("radioCanRun()", body)
        self.assertNotIn("radioHasMem", body)

    def test_list_shape(self):
        body = function_body(DET_CPP, "DetectorEngine::listJson")
        self.assertEqual(json_keys_in_order(body), ["detections"])
        out = json.loads(started_sim().handle_line("detector list")[0])
        self.assertEqual(list(out.keys()), ["detections"])
        self.assertIsInstance(out["detections"], list)

    def test_event_shapes(self):
        # detect/lost: {"ev":...} spliced in front of detectionJson.
        self.assertIn('"{\\"ev\\":\\"detect\\","', CMD_CPP)
        self.assertIn('"{\\"ev\\":\\"lost\\","', CMD_CPP)
        s = BoardSimulator({"detections": []})
        ev = json.loads(s.inject(DET)[0])
        self.assertEqual(list(ev.keys())[0], "ev")
        self.assertEqual(ev["ev"], "detect")
        # hunt: exactly ev/mac/rssi.
        hunt_src = function_body(CMD_CPP, "installCallback")
        self.assertEqual(json_keys_in_order(hunt_src), ["ev", "mac", "rssi"])
        s.handle_line("detector start")
        s.handle_line("detector hunt AA:BB:CC:DD:EE:FF")
        hunts = [json.loads(x) for x in s.advance(300)]
        self.assertEqual(list(hunts[0].keys()), ["ev", "mac", "rssi"])
        self.assertIsInstance(hunts[0]["rssi"], int)

    def test_conf_and_mode_vocab(self):
        conf_body = function_body(DET_CPP, "confName")
        fw_confs = re.findall(r'\? "(\w+)"|: "(\w+)"', conf_body)
        fw_confs = [a or b for a, b in fw_confs]
        self.assertEqual(sorted(fw_confs), ["high", "low", "med"])
        status_body = function_body(DET_CPP, "DetectorEngine::statusJson")
        for mode in ("full", "fixed", "stopped"):
            self.assertIn('"%s"' % mode, status_body)
        # Page filter <option> values are exactly the conf vocab.
        filt = re.search(r'id="filter"[^>]*>(.*?)</select>', PAGE, re.S).group(1)
        page_opts = re.findall(r'<option value="(\w+)"', filt)
        self.assertEqual(sorted(page_opts), sorted(fw_confs))

    def test_type_vocab(self):
        fw_types = re.findall(r'return "([A-Z_ ]+)";', TYPES_H)
        # Firmware switch lists UNKNOWN last (default:); simulator table
        # is enum order (UNKNOWN first). Same vocab either way.
        self.assertEqual(sorted(TYPE_NAMES), sorted(fw_types))
        self.assertEqual(TYPE_NAMES[1:], fw_types[:-1])

    def test_defaults(self):
        self.assertIn("_minConf = Confidence::MED_CONF", DET_H)
        self.assertIn("static bool streamEvents = true", CMD_CPP)
        s = BoardSimulator({"detections": []})
        st = json.loads(s.handle_line("detector status")[0])
        self.assertEqual(st["filter"], "med")
        self.assertEqual(len(s.inject(DET)), 1)      # stream on by default


class TestCommandSurface(unittest.TestCase):
    def fw_subcommands(self):
        return re.findall(r'if \(sub == "(\w+)"', CMD_CPP)

    def test_subcommands(self):
        self.assertEqual(self.fw_subcommands(),
                         ["start", "radio", "stop", "status", "list", "clear",
                          "filter", "report", "hunt", "stream"])
        # Every firmware subcommand is accepted by the simulator.
        s = BoardSimulator({"detections": []})
        for cmd in ["detector start", "detector stop", "detector status",
                    "detector list", "detector clear",
                    "detector filter med", "detector hunt off",
                    "detector radio ble",
                    "detector report networks on", "detector report computers off",
                    "detector stream on"]:
            out = s.handle_line(cmd)
            self.assertTrue(out, cmd)
            for line in out:
                self.assertNotIn('"error"', line, cmd)

    def test_reply_templates_match_source_literals(self):
        literals = [
            '{"ok":true,"cmd":"stop"}',
            '{"ok":true,"cmd":"clear"}',
            '{"ok":false,"error":"filter high|med|low"}',
            '{"ok":true,"cmd":"hunt","hunting":false}',
            '{"ok":false,"error":"hunt AA:BB:CC:DD:EE:FF|off"}',
            '{"ok":false,"error":"stream on|off"}',
            '{"ok":true,"cmd":"radio"}',
            '{"ok":false,"error":"radio wifi|ble"}',
        ]
        s = BoardSimulator({"detections": []})
        sim_out = []
        sim_out += s.handle_line("detector stop")
        sim_out += s.handle_line("detector clear")
        sim_out += s.handle_line("detector filter bogus")
        sim_out += s.handle_line("detector hunt off")
        sim_out += s.handle_line("detector hunt nope")
        sim_out += s.handle_line("detector stream nope")
        sim_out += s.handle_line("detector radio wifi")
        sim_out += s.handle_line("detector radio nope")
        for lit in literals:
            # present verbatim (escaped) in firmware source...
            self.assertIn(lit.replace('"', '\\"'), CMD_CPP, lit)
            # ...and emitted verbatim by the simulator.
            self.assertIn(lit, sim_out, lit)

    def test_usage_error_matches_source(self):
        self.assertIn("detector start|stop|status|list|clear|", CMD_CPP)
        sim_err = json.loads(BoardSimulator(
            {"detections": []}).handle_line("detector bogus")[0])["error"]
        # Source builds it from two concatenated literals; compare the
        # subcommand list it advertises against the simulator's.
        self.assertTrue(sim_err.startswith("detector start|stop|status|"))
        for sub in self.fw_subcommands():
            self.assertIn(sub, sim_err)

    def test_docs_cover_every_subcommand(self):
        for sub in self.fw_subcommands():
            self.assertRegex(DOCS, r"detector[^\n]*\b%s\b" % sub, sub)

    def test_page_only_sends_firmware_commands(self):
        sent = set(re.findall(r'send\("detector (\w+)', PAGE))
        sent |= set(re.findall(r'send\("detector (\w+) " \+', PAGE))
        self.assertTrue(sent)
        self.assertLessEqual(sent, set(self.fw_subcommands()))
        # Page never touches stream: it relies on the firmware default.
        self.assertIn("stream", sent)  # page enables event stream on connect

    def test_page_consumed_fields_exist_in_firmware(self):
        produced = set()
        for sig in ("DetectorEngine::detectionJson",
                    "DetectorEngine::statusJson",
                    "DetectorEngine::listJson"):
            produced |= set(json_keys_in_order(function_body(DET_CPP, sig)))
        produced |= {"ev"}                     # spliced by serial callback
        # Screen/tool protocol contract (firmware built to this exactly;
        # fields below are the contract, not yet extracted from C++):
        # screen.get/{ev:screen} seq/w/h/data; tool replies/events
        # tool/running/hint + per-panel payload fields.
        produced |= {"seq", "w", "h", "data", "tool", "hint", "freqMHz",
                     "bins", "load", "packets", "eapol", "handshakes",
                     "deauth", "beacons", "clients", "victims", "creds",
                     "devices"}
        # signal panel ({ev:tool,tool:"signal"}): wifi/ble lists + scan flag
        # (mac/ssid/ch/rssi/name/age overlap other panels; listed here anyway).
        produced |= {"scanning", "wifi", "ble", "ch", "age"}
        # wifite panel ({ev:tool,tool:"wifite"}): scan table + attack state
        # (tool_stream.cpp toolEventJson Wifite branch; per-target mac/ssid/ch/
        # rssi/wps/locked/cli/manuf/model are read off t.* not j.*).
        produced |= {"mode", "busy", "stopping", "sel", "result", "error",
                     "targets", "log"}
        # karma panel ({ev:tool,tool:"karma"}): dashboard counters + channel/mode
        # (tool_stream.cpp toolEventJson Karma branch; karma_attack.cpp publishes
        # via toolPublishKarma each ~1 s).
        produced |= {"probes", "clients", "networks", "pending", "queue",
                     "beacons", "karma", "clones", "portals", "activePortals",
                     "handshakes", "pmkid", "channel", "autoHop", "hopMs",
                     "paused", "bssid", "tmpl"}
        # Phone API fields, extracted from the firmware sources.
        for src in (PHONE_CPP, CRACK_CPP, SNAP_CPP):
            produced |= set(json_keys_in_order(src))
        consumed = set(re.findall(r'\bj\.(\w+)', PAGE))
        consumed |= set(re.findall(r'\bd\.(\w+)', PAGE))
        consumed.discard("_t")                 # page-local sort stamp
        consumed.discard("length")             # JS array length, not a field
        self.assertLessEqual(consumed, produced,
                             consumed - produced)


if __name__ == "__main__":
    unittest.main()


class TestPhoneApiConformance(unittest.TestCase):
    """sys/menu/files/cfg: firmware source vs simulator vs page vs docs."""

    def fw_subs(self, fn):
        body = function_body(PHONE_CPP, fn)
        return set(re.findall(r'sub == "(\w+)"', body))

    def test_command_registration_and_exemptions(self):
        for name in ("sys", "menu", "files", "cfg", "crack"):
            self.assertIn('addCommand("%s"' % name, PHONE_CPP, name)
        cli = read("src/core/serial_commands/cli.cpp")
        self.assertIn("createPhoneCommands", cli)
        serialcmds = read("src/core/serialcmds.cpp")
        for prefix in ('"detector"', '"sys"', '"menu"', '"files"', '"cfg"', '"crack"'):
            self.assertIn(prefix, serialcmds, prefix)
        # boot trap fixed + saveFile no longer dumps config to Serial
        self.assertIn('bruceConfig.startupApp = "";',
                      read("boards/ESP-General/interface.cpp"))
        self.assertNotIn("serializeJsonPretty(jsonDoc, Serial)",
                         read("src/core/config.cpp"))

    def test_simulator_speaks_every_phone_subcommand(self):
        import base64
        b64 = lambda s: base64.b64encode(s.encode()).decode()  # noqa: E731
        s = BoardSimulator({"detections": []})
        cases = [
            "sys info", "menu get", "menu stream on", "menu up", "menu down",
            "menu goto 0", "menu select 0", "menu back", "menu home",
            "files list littlefs " + b64("/"),
            "files stat littlefs " + b64("/notes.txt"),
            "cfg get", "cfg get full", "cfg wifi_list",
            "cfg set bright " + b64("50"),
            "cfg wifi_add %s %s" % (b64("X"), b64("password123")),
            "cfg wifi_remove " + b64("X"),
            "cfg ap %s %s" % (b64("AP"), b64("password123")),
            "cfg webui %s %s" % (b64("u"), b64("p")),
            "cfg colors 1 2 3",
            "settings get",
        ]
        for cmd in cases:
            out = s.handle_line(cmd)
            self.assertTrue(out, cmd)
            for line in out:
                j = json.loads(line)
                self.assertNotIn("error", j, cmd + " -> " + line)
        # firmware subcommand vocab is a subset of what docs advertise
        for fn in ("sysCallback", "menuCallback", "filesCallback"):
            for sub in self.fw_subs(fn):
                self.assertIn(sub, DOCS, fn + " " + sub)
        for sub in ("get", "set", "wifi_list", "wifi_add", "wifi_remove",
                    "ap", "webui", "colors"):
            self.assertIn(sub, DOCS, sub)
            self.assertIn('"%s"' % sub, PHONE_CPP, sub)

    def test_page_sends_only_firmware_prefixes_and_tabs_exist(self):
        sent = set(re.findall(r'send\("(\w+) ', PAGE))
        sent |= set(re.findall(r'request\("(\w+) ', PAGE))
        self.assertLessEqual(sent, {"detector", "sys", "menu", "files",
                                    "cfg", "screen", "tool", "crack"})
        for tab in ("Detector", "WiFi", "Bluetooth", "RF", "Crack", "System", "Terminal"):
            self.assertIn('id="tab%s"' % tab, PAGE)
            self.assertIn('id="panel%s"' % tab, PAGE)
        # demo board answers the same prefixes
        for head in ('head === "sys"', 'head === "menu"', 'head === "files"',
                     'head === "cfg"', 'head === "screen"',
                     'head === "tool"', 'head === "crack"'):
            self.assertIn(head, PAGE, head)

    def test_menu_snapshot_not_global_options(self):
        self.assertIn("menuSnapshotPublish", read("src/core/display.cpp"))
        self.assertIn("menuSnapshotGet", read("src/core/utils.cpp"))
        self.assertIn("DetectorEngine::instance().stop()",
                      read("src/core/display.cpp"))  # arbitration
        snap_keys = json_keys_in_order(function_body(SNAP_CPP, "String menuSnapshotJson"))
        m = json.loads(BoardSimulator(
            {"detections": []}).handle_line("menu get")[0])
        self.assertEqual(list(m.keys()),
                         [k for k in snap_keys if k != "ev"][:7])
        self.assertEqual(snap_keys[-4:], ["n", "label", "enabled", "selected"])
        self.assertEqual(list(m["options"][0].keys()),
                         ["n", "label", "enabled", "selected"])


class TestScreenToolContract(unittest.TestCase):
    """Screen mirror + tool panels: contract vs simulator vs page.

    The firmware side is built to the same contract separately, so these
    pin the exact shapes the page consumes and the simulator emits; a
    firmware deviation should fail here loudly once its source lands
    and this class is pointed at it.
    """

    def test_simulator_screen_tool_shapes(self):
        s = BoardSimulator({"detections": []})
        j = json.loads(s.handle_line("screen get")[0])
        self.assertEqual(list(j.keys()),
                         ["ok", "cmd", "seq", "w", "h", "data"])
        out = [json.loads(x) for x in s.handle_line("screen stream on")]
        self.assertEqual(out[0]["cmd"], "screen.stream")
        ev = [x for x in out if x.get("ev") == "screen"][0]
        self.assertEqual(list(ev.keys()), ["ev", "seq", "w", "h", "data"])
        panel_keys = {
            "sdr": {"ev", "tool", "running", "freqMHz", "bins"},
            "channel": {"ev", "tool", "running", "ch", "load", "peak",
                        "rssi"},
            "sniffer": {"ev", "tool", "running", "packets", "eapol",
                        "handshakes", "deauth", "channel", "mode",
                        "beacons"},
            "evilportal": {"ev", "tool", "running", "ssid", "clients",
                           "victims", "creds"},
            "ble": {"ev", "tool", "running", "devices"},
        }
        for name, keys in panel_keys.items():
            out = [json.loads(x)
                   for x in s.handle_line("tool start " + name)]
            self.assertEqual(out[0]["cmd"], "tool.start")
            self.assertIn("hint", out[0])
            ev = [x for x in out if x.get("ev") == "tool"][0]
            self.assertEqual(set(ev.keys()), keys, name)
            st = json.loads(s.handle_line("tool status")[0])
            self.assertEqual((st["tool"], st["running"]), (name, True))
        j = json.loads(s.handle_line("tool stop")[0])
        self.assertEqual(j["cmd"], "tool.stop")
        self.assertFalse(j["running"])

    def test_page_speaks_screen_tool_contract(self):
        for lit in ('send("screen stream on")', 'send("screen stream off")',
                    'send("screen get")', 'send("tool status")',
                    'send("tool stop")',
                    'send("tool set freq_up 1")',
                    'send("tool set freq_down 1")',
                    'j.ev === "screen"', 'j.ev === "tool"',
                    'j.cmd === "screen.get"'):
            self.assertIn(lit, PAGE, lit)
        for name in ("sdr", "channel", "sniffer", "evilportal", "ble"):
            self.assertRegex(PAGE, r"\b%s:\s*\{ label:" % name, name)
        # Stream is tab-scoped: on in category tabs, off elsewhere.
        self.assertIn('CATEGORIES.includes(currentTab)', PAGE)
        self.assertNotIn('id="tabNavigator"', PAGE)
        self.assertNotIn('id="tabFiles"', PAGE)
        self.assertIn('id="filesSection"', PAGE)
        self.assertNotIn("Quick panels", PAGE)
        self.assertNotIn("No tool running", PAGE)
        self.assertIn('id="aboutBox"', PAGE)
        self.assertIn("updateScreenStream", PAGE)
        # Pocket mode (Hide screen): mobile-only black-out overlay + unlock logic.
        self.assertIn('id="hideScreenBtn"', PAGE)
        self.assertIn('id="pocketOverlay"', PAGE)
        for sym in ("openPocket", "closePocket", "isMobileDevice", "acquireWakeLock"):
            self.assertIn(sym, PAGE, sym)

    def test_wifite_dedicated_panel(self):
        # WiFite is a dedicated JSON panel (scan table + attack actions), not a
        # screen-scraped native menu: markup, renderer and engine wiring present.
        self.assertIn('id="toolPanelWifite"', PAGE)
        self.assertIn('id="wfRows"', PAGE)            # scan table body
        for bid in ("wfRescan", "wfStop", "wfAuto", "wfPixie", "wfBrute", "wfPin"):
            self.assertIn('id="%s"' % bid, PAGE, bid)
        self.assertIn("renderWifite", PAGE)
        self.assertIn("wifite: renderWifite", PAGE)   # in TOOL_RENDERERS
        self.assertIn('"WiFite": "wifite"', PAGE)      # MENU_ENGINE_PANELS + MENU_TOOL_PANELS
        # launched as an engine via `tool start`, driven by `tool set`.
        for cmd in ("tool set rescan", "tool set attack pixie", "tool set select "):
            self.assertIn(cmd, PAGE, cmd)

    def test_page_filters_main_menu_keeps_firmware_index(self):
        # "Main Menu"/"Back"/main-menu "Files" hidden display-only; the
        # original firmware index o.n is sent verbatim on select.
        self.assertIn("isMainMenuLabel", PAGE)
        self.assertIn("isBackLabel", PAGE)
        self.assertIn("isNavHiddenLabel", PAGE)
        self.assertIn("isNavHiddenLabel", PAGE)
        self.assertIn(".filter(o => !isNavHiddenLabel(o.label, j.title))", PAGE)
        # The click handler passes the firmware index o.n through launchMenuItem,
        # which sends it verbatim on the menu-select path (P2 routes engine-panel
        # labels to `tool start` instead; everything else keeps `menu select`).
        self.assertIn("launchMenuItem(o.label, o.n, j.seq)", PAGE)
        self.assertIn('send("menu select " + n + " " + seq)', PAGE)

    def test_page_branding_and_collapsed_screen_settings(self):
        self.assertIn("<title>SquachBruce", PAGE)
        self.assertIn('<h1><img class="logo" src="icons/icon-192.png" '
                      'alt="">SquachBruce</h1>', PAGE)
        self.assertNotIn("<title>Bruce", PAGE)
        manifest = read("webui-usb/manifest.webmanifest")
        self.assertIn('"name": "SquachBruce Phone Page"', manifest)
        self.assertIn('"short_name": "SquachBruce"', manifest)
        # Screen settings collapsed by default (details, no open attr)
        self.assertIn('<details class="screen-settings" '
                      'id="screenSettings">', PAGE)
        self.assertNotRegex(PAGE, r"<details[^>]*\bopen\b")
        self.assertIn("Screen settings (no display on this device)", PAGE)

    def test_binlog_fn_codes_cover_reference_parser(self):
        ref = read("embedded_resources/web_interface/index.js")
        keys_map = re.search(r"let keysMap = \{(.*?)\n    \};", ref, re.S)
        ref_fns = {int(x) for x in
                   re.findall(r"^\s*(\d+): \[", keys_map.group(1), re.M)}
        page_map = re.search(r"const BINLOG_KEYS = \{(.*?)\n\};", PAGE, re.S)
        page_fns = {int(x) for x in
                    re.findall(r"(\d+): \[", page_map.group(1))}
        self.assertLessEqual(ref_fns, page_fns,
                             "page parser missing fn codes %s"
                             % (ref_fns - page_fns))
        # fn19 DRAWPIXEL: reference switch handles it but its keysMap
        # omits it (would throw); page handles it explicitly.
        self.assertNotIn(19, ref_fns)
        self.assertIn(19, page_fns)
        self.assertEqual(page_fns, set(range(22)) | {99})

    def test_sw_cache_bumped_and_copies_in_sync(self):
        webui_sw = read("webui-usb/sw.js")
        self.assertEqual(webui_sw, read("docs/sw.js"))
        m = re.search(r'bruce-detector-v(\d+)', webui_sw)
        self.assertIsNotNone(m)
        self.assertGreaterEqual(int(m.group(1)), 7)

    def test_sw_network_first_html_and_update_reload(self):
        # Regression: cache-first SW served a stale index at the root
        # URL while ?demo=1 (different cache key) showed current.
        sw = read("webui-usb/sw.js")
        self.assertGreaterEqual(
            int(re.search(r"bruce-detector-v(\d+)", sw).group(1)), 18)
        self.assertIn('req.mode === "navigate"', sw)
        self.assertIn("isHtml(req, url)", sw)
        # network-first: fetch before cache fallback for HTML
        html_branch = sw.split("if (isHtml(req, url))")[1]
        self.assertLess(html_branch.index("fetch(req)"),
                        html_branch.index("caches.match"))
        # activate deletes old caches, then claims clients
        self.assertIn("caches.delete(k)", sw)
        self.assertIn("clients.claim()", sw)
        self.assertIn("skipWaiting()", sw)
        for name in ("index.html", "flash.html", "commands.html"):
            page = read("webui-usb/" + name)
            self.assertEqual(page, read("docs/" + name), name)
            # index.html's SW registration lives in app.js (external); the others inline.
            js = read("webui-usb/app.js") if name == "index.html" else page
            self.assertIn("controllerchange", js, name)
            self.assertIn("sb-sw-reloaded", js, name)
            self.assertIn("reg.update()", js, name)
        # The page's JS is an external, deferred app.js: kept in sync across trees,
        # linked from the page, and precached by the service worker.
        self.assertEqual(read("webui-usb/app.js"), read("docs/app.js"))
        self.assertIn('<script defer src="app.js"></script>', read("webui-usb/index.html"))
        self.assertIn('"./app.js"', read("webui-usb/sw.js"))
        # logo/favicon are real files (not fragile data-URIs), kept in
        # sync across trees; manifest icons make the installed app use
        # the SquachBruce logo instead of a generic placeholder
        for icon in ("icon-192.png", "icon-512.png",
                     "icon-maskable-512.png", "apple-touch-icon.png",
                     "favicon-32.png"):
            with open(os.path.join(ROOT, "webui-usb/icons", icon),
                      "rb") as f:
                webui_icon = f.read()
            with open(os.path.join(ROOT, "docs/icons", icon), "rb") as f:
                self.assertEqual(webui_icon, f.read(), icon)
        self.assertIn('href="icons/favicon-32.png"', PAGE)
        self.assertIn('href="icons/apple-touch-icon.png"', PAGE)
        manifest = read("webui-usb/manifest.webmanifest")
        self.assertIn('"src": "icons/icon-192.png"', manifest)
        self.assertIn('"src": "icons/icon-512.png"', manifest)
        self.assertIn('"purpose": "maskable"', manifest)
        # back links go to explicit current index, not bare ./
        self.assertIn('href="index.html"', read("webui-usb/flash.html"))
        self.assertNotIn('href="./"', read("webui-usb/flash.html"))
        self.assertIn('href="index.html"', read("webui-usb/commands.html"))


class TestCommandReference(unittest.TestCase):
    """Terminal command reference vs firmware registrations.

    The reference data block is embedded identically in the Terminal
    tab (webui-usb/index.html) and the standalone page
    (webui-usb/commands.html). Every command name the firmware
    registers for this board build must appear in it, so adding a
    serial command without documenting it breaks this test.
    """

    @staticmethod
    def _block(src):
        m = re.search(r"/\*COMMAND_REFERENCE_START\*/(.*?)"
                      r"/\*COMMAND_REFERENCE_END\*/", src, re.S)
        assert m, "COMMAND_REFERENCE block missing"
        return m.group(1)

    @classmethod
    def setUpClass(cls):
        cls.page_block = cls._block(PAGE)
        cls.cmds_page = read("webui-usb/commands.html")
        cls.cmds_block = cls._block(cls.cmds_page)
        raw = re.search(r"const COMMAND_REFERENCE = (\[.*\]);",
                        cls.page_block, re.S).group(1)
        cls.data = json.loads(raw)
        cls.entries = [e for _cat, es in cls.data for e in es]
        cls.syntaxes = [e[0] for e in cls.entries]
        cls.haystack = " ".join(
            (e[0] + " " + e[1]).lower() for e in cls.entries)

    def test_both_copies_identical_and_linked(self):
        self.assertEqual(self.page_block, self.cmds_block)
        self.assertEqual(self.cmds_page, read("docs/commands.html"))
        self.assertIn('href="commands.html"', PAGE)
        self.assertIn('id="cmdRefLink"', PAGE)
        self.assertIn('href="index.html"', self.cmds_page)
        sw = read("webui-usb/sw.js")
        self.assertIn('"./commands.html"', sw)
        self.assertGreaterEqual(
            int(re.search(r"bruce-detector-v(\d+)", sw).group(1)), 14)
        self.assertGreaterEqual(len(self.entries), 140)
        self.assertGreaterEqual(len(self.data), 10)

    def test_registered_command_names_covered(self):
        # Board build gates: no RGB LED / speaker on the bare devkit,
        # RF_DEBUG off, wire logic-analyzer held back (see cli.cpp).
        ini = read("boards/ESP-General/ESP-General.ini")
        self.assertNotIn("HAS_RGB_LED", ini)
        self.assertNotIn("HAS_SPEAKER", ini)
        self.assertIn("#define RF_DEBUG 0",
                      read("src/modules/rf/protocols/rf_config.h"))
        skip_files = {"led_commands.cpp"}
        skip_names = {"play", "music_player", "tts", "say",
                      "selftest", "keeloqtest", "keeloqfiletest",
                      "capture", "dump", "responder"}
        # wire la status/dump/capture are inside createWireLaCommand,
        # which is not called; "status"/"dump" appear elsewhere anyway.
        names = set()
        cmd_dir = os.path.join(ROOT, "src/core/serial_commands")
        for fn in sorted(os.listdir(cmd_dir)):
            if not fn.endswith(".cpp") or fn in skip_files:
                continue
            src = read("src/core/serial_commands/" + fn)
            src = "\n".join(
                ln for ln in src.splitlines()
                if not ln.strip().startswith("//"))
            if fn == "wire_commands.cpp":
                src = src.split("void createWireLaCommand")[0] + \
                    src.split("void createWireContCommand", 1)[1]
            for lit in re.findall(
                    r"add(?:CompositeCmd|CompositeCommand|Command|Cmd|"
                    r"SingleArgCmd|SingleArgumentCommand|BoundlessCmd|"
                    r"BoundlessCommand)\(\"([^\"]+)\"", src):
                for alias in lit.split(","):
                    alias = alias.strip()
                    if "/" in alias:  # set/tings -> set, settings
                        parts, cur = alias.split("/"), ""
                        for part in parts:
                            cur += part
                            names.add(cur.lower())
                    elif alias:
                        names.add(alias.lower())
        missing = sorted(
            n for n in names - skip_names
            if not re.search(r"(?<![a-z0-9_])" + re.escape(n) +
                             r"(?![a-z0-9_])", self.haystack))
        self.assertEqual(missing, [],
                         "registered commands missing from reference")

    def test_json_api_subcommands_covered(self):
        # detector/sys/menu/files/tool/cfg subcommands are dispatched
        # by string compare, not registration; extract and check each
        # "prefix sub" appears in a reference syntax.
        checks = [
            ("detector", CMD_CPP, "detectorCallback"),
            ("sys", PHONE_CPP, "sysCallback"),
            ("menu", PHONE_CPP, "menuCallback"),
            ("files", PHONE_CPP, "filesCallback"),
            ("tool", PHONE_CPP, "toolCallback"),
            ("cfg", PHONE_CPP, "phoneCfgDispatch"),
            ("crack", PHONE_CPP, "crackCallback"),
        ]
        joined = "\n".join(self.syntaxes)
        for prefix, src, fn in checks:
            body = function_body(src, fn)
            subs = set(re.findall(r'sub == "([a-z_]+)"', body))
            self.assertTrue(subs, prefix)
            for sub in subs:
                ok = (prefix + " " + sub) in joined or \
                    (prefix + " up|down" in joined and sub in ("up", "down"))
                self.assertTrue(ok, "%s %s missing" % (prefix, sub))


class TestBrowserFlasher(unittest.TestCase):
    """flash.html + hosted firmware manifest/bin vs published copies."""

    def test_manifest_bin_hash_and_copies(self):
        import hashlib
        man = json.loads(read("webui-usb/firmware/manifest.json"))
        self.assertEqual(man, json.loads(read("docs/firmware/manifest.json")))
        self.assertEqual(man["chip"], "ESP32-S3")
        self.assertEqual(man["address"], 0)
        for base in ("webui-usb/firmware/", "docs/firmware/"):
            data = open(os.path.join(ROOT, base + man["file"]), "rb").read()
            self.assertEqual(len(data), man["size"], base)
            self.assertEqual(hashlib.sha256(data).hexdigest(), man["sha256"], base)
        # exactly one current bin per tree (repo size)
        for base in ("webui-usb/firmware", "docs/firmware"):
            bins = [f for f in os.listdir(os.path.join(ROOT, base))
                    if f.endswith(".bin")]
            self.assertEqual(bins, [man["file"]], base)

    def test_flash_page_linked_and_sw(self):
        self.assertEqual(read("webui-usb/flash.html"), read("docs/flash.html"))
        # The flasher logic lives in a shared module (flash.js) imported by both
        # flash.html (standalone) and the Flash tab in index.html.
        self.assertEqual(read("webui-usb/flash.js"), read("docs/flash.js"))
        self.assertEqual(read("webui-usb/esptool-js.bundle.js"),
                         read("docs/esptool-js.bundle.js"))
        self.assertIn("Apache License", read("webui-usb/esptool-js.LICENSE"))
        # The flasher lives in the Flash tab (import below); the standalone
        # flash.html still exists and is precached, but the page no longer links it.
        flash_html = read("webui-usb/flash.html")
        self.assertIn("flash.js", flash_html)        # page imports the module
        flash = read("webui-usb/flash.js")
        self.assertIn("esptool-js.bundle.js", flash)  # module loads esptool-js
        self.assertIn("ESP32-S3", flash)              # chip guard lives here
        self.assertIn('import("./flash.js")', PAGE)   # Flash tab inits in-page
        sw = read("webui-usb/sw.js")
        self.assertIn('"./flash.html"', sw)
        self.assertIn('"./flash.js"', sw)             # module precached
        precache = re.search(r"PRECACHE = \[(.*?)\]", sw).group(1)
        self.assertNotIn(".bin", precache)  # 4 MB bin runtime-fetched only
