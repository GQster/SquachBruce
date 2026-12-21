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
    for m in re.finditer(r'\\"([A-Za-z]+)\\":', body):
        if m.group(1) not in keys:
            keys.append(m.group(1))
    return keys


DET_CPP = read("src/modules/detector/detector.cpp")
DET_H = read("src/modules/detector/detector.h")
TYPES_H = read("src/modules/detector/detector_types.h")
CMD_CPP = read("src/core/serial_commands/detector_commands.cpp")
DOCS = read("docs/DETECTOR.md")
PAGE = read("webui-usb/index.html")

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
        self.assertEqual(list(d.keys()), fw_keys)
        for k in ("mac", "type", "conf", "name", "vendor"):
            self.assertIsInstance(d[k], str, k)
        for k in ("rssi", "peak", "ch", "seen", "ageMs"):
            self.assertIsInstance(d[k], int, k)
        self.assertIsInstance(d["ble"], bool)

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
        self.assertEqual(list(st2.keys()), fw_keys[:-1])
        self.assertIn('if (_huntActive) j += ",\\"huntMac\\"', body)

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
        page_opts = re.findall(r'<option value="(\w+)"', PAGE)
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
                         ["start", "stop", "status", "list", "clear",
                          "filter", "hunt", "stream"])
        # Every firmware subcommand is accepted by the simulator.
        s = BoardSimulator({"detections": []})
        for cmd in ["detector start", "detector stop", "detector status",
                    "detector list", "detector clear",
                    "detector filter med", "detector hunt off",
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
        ]
        s = BoardSimulator({"detections": []})
        sim_out = []
        sim_out += s.handle_line("detector stop")
        sim_out += s.handle_line("detector clear")
        sim_out += s.handle_line("detector filter bogus")
        sim_out += s.handle_line("detector hunt off")
        sim_out += s.handle_line("detector hunt nope")
        sim_out += s.handle_line("detector stream nope")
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
        consumed = set(re.findall(r'\bj\.(\w+)', PAGE))
        consumed |= set(re.findall(r'\bd\.(\w+)', PAGE))
        consumed.discard("_t")                 # page-local sort stamp
        self.assertLessEqual(consumed, produced,
                             consumed - produced)


if __name__ == "__main__":
    unittest.main()
