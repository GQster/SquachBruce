#!/usr/bin/env python3
"""Simulator behaviour tests (deterministic, virtual clock)."""
import json
import os
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simulator import BoardSimulator, parse_mac_sscanf  # noqa: E402

DET = {"mac": "AA:BB:CC:DD:EE:FF", "type": "FLOCK", "conf": "high",
       "rssi": -60, "ch": 6, "ble": False, "name": "x", "vendor": "y"}


def sim(scenario=None):
    return BoardSimulator({"detections": []} if scenario is None else scenario)


def jlines(lines):
    return [json.loads(x) for x in lines]


class TestCommands(unittest.TestCase):
    def test_status_defaults(self):
        self.assertEqual(
            sim().handle_line("detector status"),
            ['{"running":false,"mode":"stopped","channel":0,'
             '"filter":"med","count":0,"hunting":false}'])

    def test_bare_detector_is_status(self):
        s = sim()
        self.assertEqual(s.handle_line("detector"),
                         s.handle_line("detector status"))

    def test_start_replies_ok_then_status(self):
        out = sim().handle_line("detector start")
        self.assertEqual(out[0], '{"ok":true,"cmd":"start"}')
        st = json.loads(out[1])
        self.assertTrue(st["running"])
        self.assertEqual(st["mode"], "full")

    def test_stop_reply_only_and_status(self):
        s = sim()
        s.handle_line("detector start")
        self.assertEqual(s.handle_line("detector stop"),
                         ['{"ok":true,"cmd":"stop"}'])
        st = json.loads(s.handle_line("detector status")[0])
        self.assertEqual((st["running"], st["mode"], st["channel"]),
                         (False, "stopped", 0))

    def test_subcommand_case_insensitive_crlf_tolerated(self):
        s = sim()
        self.assertEqual(s.handle_line("detector START\r"),
                         s.handle_line("detector start"))

    def test_unknown_subcommand_usage_error(self):
        self.assertEqual(
            sim().handle_line("detector bogus"),
            ['{"ok":false,"error":"detector start|stop|status|list|clear|'
             'filter <high|med|low>|hunt <mac|off>|stream <on|off>"}'])

    def test_unknown_command_non_json_error(self):
        out = sim().handle_line("wifi scan")
        self.assertTrue(out[0].startswith("ERROR: "))
        with self.assertRaises(json.JSONDecodeError):
            json.loads(out[0])

    def test_blank_line_no_reply(self):
        self.assertEqual(sim().handle_line(""), [])
        self.assertEqual(sim().handle_line("\r"), [])

    def test_list_empty(self):
        self.assertEqual(sim().handle_line("detector list"),
                         ['{"detections":[]}'])

    def test_clear_reply_and_empties(self):
        s = sim()
        s.inject(DET)
        self.assertEqual(s.handle_line("detector clear"),
                         ['{"ok":true,"cmd":"clear"}'])
        self.assertEqual(s.handle_line("detector list"),
                         ['{"detections":[]}'])


class TestFilter(unittest.TestCase):
    def setUp(self):
        self.s = sim()
        for conf, mac in [("low", "00:00:00:00:00:01"),
                          ("med", "00:00:00:00:00:02"),
                          ("high", "00:00:00:00:00:03")]:
            self.s.inject(dict(DET, conf=conf, mac=mac))

    def count(self):
        return json.loads(self.s.handle_line("detector status")[0])["count"]

    def test_default_med_hides_low_in_list_and_count(self):
        self.assertEqual(self.count(), 2)
        macs = [d["mac"] for d in
                json.loads(self.s.handle_line("detector list")[0])["detections"]]
        self.assertNotIn("00:00:00:00:00:01", macs)

    def test_filter_levels_and_aliases(self):
        for arg, want in [("high", 1), ("med", 2), ("medium", 2),
                          ("low", 3), ("all", 3), ("HIGH", 1)]:
            st = json.loads(self.s.handle_line(f"detector filter {arg}")[0])
            self.assertEqual(st["count"], want, arg)
            self.assertIn(st["filter"], ("high", "med", "low"))

    def test_filter_reply_is_status_not_ok(self):
        out = self.s.handle_line("detector filter high")
        self.assertEqual(len(out), 1)
        self.assertNotIn("ok", json.loads(out[0]))

    def test_filter_invalid(self):
        self.assertEqual(self.s.handle_line("detector filter bogus"),
                         ['{"ok":false,"error":"filter high|med|low"}'])
        self.assertEqual(self.s.handle_line("detector filter"),
                         ['{"ok":false,"error":"filter high|med|low"}'])

    def test_below_filter_detect_event_suppressed_but_stored(self):
        s = sim()  # default med
        self.assertEqual(s.inject(dict(DET, conf="low")), [])
        s.handle_line("detector filter low")
        self.assertEqual(len(json.loads(
            s.handle_line("detector list")[0])["detections"]), 1)


class TestStreamAndEvents(unittest.TestCase):
    def test_detect_event_shape_and_field_order(self):
        out = sim().inject(DET)
        self.assertEqual(
            out, ['{"ev":"detect","mac":"AA:BB:CC:DD:EE:FF","type":"FLOCK",'
                  '"conf":"high","rssi":-60,"peak":-60,"ch":6,"ble":false,'
                  '"name":"x","vendor":"y","seen":1,"ageMs":0}'])

    def test_refresh_no_event_smoothing_seen_peak(self):
        s = sim()
        s.inject(DET)
        self.assertEqual(s.inject(dict(DET, rssi=-40)), [])
        d = json.loads(s.handle_line("detector list")[0])["detections"][0]
        self.assertEqual((d["seen"], d["peak"]), (2, -40))
        self.assertEqual(d["rssi"], (-60 * 3 + -40) // 4)

    def test_dedupe_mac_plus_type(self):
        s = sim()
        s.inject(DET)
        s.inject(dict(DET, type="CAMERA"))
        self.assertEqual(json.loads(
            s.handle_line("detector status")[0])["count"], 2)

    def test_stream_off_suppresses_events_not_replies(self):
        s = sim()
        self.assertEqual(s.handle_line("detector stream off"),
                         ['{"ok":true,"cmd":"stream","stream":false}'])
        self.assertEqual(s.inject(DET), [])
        self.assertEqual(len(s.handle_line("detector list")), 1)
        self.assertEqual(s.handle_line("detector stream ON"),
                         ['{"ok":true,"cmd":"stream","stream":true}'])
        self.assertEqual(len(s.inject(dict(DET, mac="00:00:00:00:00:09"))), 1)

    def test_stream_invalid(self):
        self.assertEqual(sim().handle_line("detector stream maybe"),
                         ['{"ok":false,"error":"stream on|off"}'])

    def test_expiry_lost_event_after_60s(self):
        s = sim()
        s.handle_line("detector start")
        s.inject(DET)
        self.assertEqual(s.advance(60000), [])       # not yet (> 60000)
        out = jlines(s.advance(1000))
        self.assertEqual([o["ev"] for o in out], ["lost"])
        self.assertGreater(out[0]["ageMs"], 60000)
        self.assertEqual(s.handle_line("detector list"),
                         ['{"detections":[]}'])

    def test_no_expiry_while_stopped(self):
        s = sim()
        s.inject(DET)
        self.assertEqual(s.advance(120000), [])
        self.assertEqual(json.loads(
            s.handle_line("detector status")[0])["count"], 1)

    def test_age_ms_grows(self):
        s = sim()
        s.inject(DET)
        s.advance(5000)
        d = json.loads(s.handle_line("detector list")[0])["detections"][0]
        self.assertEqual(d["ageMs"], 5000)

    def test_list_newest_first(self):
        s = sim()
        s.inject(dict(DET, mac="00:00:00:00:00:01"))
        s.advance(100)
        s.inject(dict(DET, mac="00:00:00:00:00:02"))
        macs = [d["mac"] for d in
                json.loads(s.handle_line("detector list")[0])["detections"]]
        self.assertEqual(macs, ["00:00:00:00:00:02", "00:00:00:00:00:01"])

    def test_channel_hops_1_to_13(self):
        s = sim()
        s.handle_line("detector start")
        seen = []
        for _ in range(13):
            s.advance(250)
            seen.append(json.loads(
                s.handle_line("detector status")[0])["channel"])
        self.assertEqual(seen, list(range(1, 14)))


class TestHunt(unittest.TestCase):
    def test_hunt_reply_status_with_huntmac_and_autostart(self):
        s = sim()
        st = json.loads(s.handle_line(
            "detector hunt aa:bb:cc:dd:ee:ff")[0])
        self.assertTrue(st["running"])          # auto-started
        self.assertTrue(st["hunting"])
        self.assertEqual(st["huntMac"], "AA:BB:CC:DD:EE:FF")

    def test_hunt_events_4hz(self):
        s = sim()
        s.handle_line("detector start")
        s.inject(DET)
        s.handle_line("detector hunt AA:BB:CC:DD:EE:FF")
        out = jlines(s.advance(1000))
        hunts = [o for o in out if o["ev"] == "hunt"]
        self.assertEqual(len(hunts), 4)
        self.assertEqual(hunts[0], {"ev": "hunt",
                                    "mac": "AA:BB:CC:DD:EE:FF", "rssi": -60})

    def test_hunt_no_events_until_seen(self):
        s = sim()
        s.handle_line("detector hunt AA:BB:CC:DD:EE:FF")
        self.assertEqual(s.advance(1000), [])

    def test_hunt_off_and_empty(self):
        s = sim()
        s.handle_line("detector hunt AA:BB:CC:DD:EE:FF")
        self.assertEqual(s.handle_line("detector hunt off"),
                         ['{"ok":true,"cmd":"hunt","hunting":false}'])
        st = json.loads(s.handle_line("detector status")[0])
        self.assertFalse(st["hunting"])
        self.assertNotIn("huntMac", st)
        self.assertEqual(s.handle_line("detector hunt"),
                         ['{"ok":true,"cmd":"hunt","hunting":false}'])

    def test_hunt_off_uppercase_rejected_firmware_quirk(self):
        # detector_commands.cpp:100 compares arg == "off" without
        # lowercasing (filter/stream do lowercase).
        self.assertEqual(sim().handle_line("detector hunt OFF"),
                         ['{"ok":false,"error":"hunt AA:BB:CC:DD:EE:FF|off"}'])

    def test_hunt_invalid_mac(self):
        for bad in ["ZZ:BB:CC:DD:EE:FF", "AA:BB:CC", "AA-BB-CC-DD-EE-FF"]:
            self.assertEqual(
                sim().handle_line(f"detector hunt {bad}"),
                ['{"ok":false,"error":"hunt AA:BB:CC:DD:EE:FF|off"}'], bad)

    def test_parse_mac_sscanf_leniency(self):
        # Verified against C sscanf("%02x:...") -- see README known issues.
        self.assertEqual(parse_mac_sscanf("A:B:C:D:E:F"),
                         "0A:0B:0C:0D:0E:0F")
        self.assertEqual(parse_mac_sscanf("AA:BB:CC:DD:EE:FFjunk"),
                         "AA:BB:CC:DD:EE:FF")
        self.assertEqual(parse_mac_sscanf("-1:BB:CC:DD:EE:FF"),
                         "FF:BB:CC:DD:EE:FF")
        self.assertEqual(parse_mac_sscanf("AA:BB:CC:DD:EE:100"),
                         "AA:BB:CC:DD:EE:10")
        self.assertIsNone(parse_mac_sscanf("0xAA:BB:CC:DD:EE:FF"))


class TestScriptedScenario(unittest.TestCase):
    def test_default_scenario_streams_and_loses(self):
        s = BoardSimulator()                     # default script
        s.handle_line("detector filter low")     # include the low CAMERA
        s.handle_line("detector start")
        events = jlines(s.advance(3000))
        detects = [e for e in events if e["ev"] == "detect"]
        self.assertEqual([d["type"] for d in detects],
                         ["FLOCK", "AIRTAG", "CAMERA", "AXON", "HACKER"])
        self.assertEqual(json.loads(
            s.handle_line("detector status")[0])["count"], 5)
        later = jlines(s.advance(25000))         # HACKER lostAfterMs=20000
        self.assertIn("lost", [e["ev"] for e in later])

    def test_no_events_before_start(self):
        s = BoardSimulator()
        self.assertEqual(s.advance(5000), [])
        s.handle_line("detector start")
        self.assertTrue(s.advance(100))

    def test_clear_then_redetect(self):
        s = BoardSimulator()
        s.handle_line("detector start")
        s.advance(100)
        s.handle_line("detector clear")
        events = jlines(s.advance(100))
        self.assertEqual([e["ev"] for e in events], ["detect"])


class TestCliTransports(unittest.TestCase):
    here = os.path.dirname(os.path.abspath(__file__))

    def test_stdio_crlf_and_scripted_event(self):
        p = subprocess.Popen(
            [sys.executable, os.path.join(self.here, "simulator.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        try:
            p.stdin.write(b"detector start\n")
            p.stdin.flush()
            time.sleep(0.6)                      # first scripted detect
            p.stdin.write(b"detector status\n")
            p.stdin.flush()
            time.sleep(0.2)
        finally:
            p.stdin.close()
        out = p.stdout.read()
        p.stdout.close()
        p.wait(timeout=5)
        self.assertIn(b'{"ok":true,"cmd":"start"}\r\n', out)
        self.assertIn(b'"ev":"detect"', out)
        for line in out.split(b"\r\n"):
            if line:
                json.loads(line)                 # every line is JSON

    def test_pty(self):
        import pty as pty_mod
        p = subprocess.Popen(
            [sys.executable, os.path.join(self.here, "simulator.py"),
             "--pty", "--no-script"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE)
        try:
            slave_path = p.stderr.readline().decode().strip()
            self.assertTrue(slave_path.startswith("/dev/"))
            fd = os.open(slave_path, os.O_RDWR | os.O_NONBLOCK)
            try:
                os.write(fd, b"detector status\n")
                data = b""
                deadline = time.time() + 5
                while b"\r\n" not in data and time.time() < deadline:
                    try:
                        data += os.read(fd, 4096)
                    except BlockingIOError:
                        time.sleep(0.05)
                st = json.loads(data.split(b"\r\n")[0])
                self.assertEqual(st["mode"], "stopped")
            finally:
                os.close(fd)
        finally:
            p.terminate()
            p.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
