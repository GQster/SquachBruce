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

    @unittest.skipUnless(os.name == "posix",
                         "simulator stdio/pty transports need POSIX select/pty")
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

    @unittest.skipUnless(os.name == "posix", "simulator --pty needs POSIX pty/termios")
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


class TestPhoneApi(unittest.TestCase):
    """sys/menu/files/cfg mirror (phone_commands.cpp)."""

    def b64(self, s):
        import base64
        return base64.b64encode(
            s if isinstance(s, bytes) else s.encode()).decode()

    def test_sys_info_shape_and_reboot(self):
        s = sim()
        j = json.loads(s.handle_line("sys info")[0])
        self.assertTrue(j["ok"])
        self.assertEqual(j["cmd"], "sys.info")
        self.assertIsNone(j["battery"])          # no gauge on this board
        self.assertFalse(j["sd"]["mounted"])
        self.assertTrue(j["littlefs"]["mounted"])
        self.assertIn("detector", j)
        self.assertEqual(s.handle_line("sys reboot")[0],
                         '{"ok":true,"cmd":"sys.reboot"}')
        self.assertIn("error", json.loads(s.handle_line("sys bogus")[0]))

    def test_menu_mirror_select_goto_stream_stale_seq(self):
        s = sim()
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["title"], m["active"], m["index"]),
                         ("Main Menu", True, 0))
        self.assertEqual([o["label"] for o in m["options"]][:2],
                         ["WiFi", "Bluetooth"])
        s.handle_line("menu stream on")
        out = jlines(s.handle_line("menu goto 1 %d" % m["seq"]))
        self.assertEqual(out[0]["cmd"], "menu.goto")
        self.assertEqual(out[1]["ev"], "menu")
        self.assertEqual(out[1]["index"], 1)
        # stale seq rejected
        bad = json.loads(s.handle_line("menu select 0 %d" % m["seq"])[0])
        self.assertFalse(bad["ok"])
        self.assertIn("stale", bad["error"])
        # select WiFi -> submenu; select Sniffer -> running, detector stopped
        s.handle_line("detector start")
        m = json.loads(s.handle_line("menu get")[0])
        s.handle_line("menu select 0 %d" % m["seq"])
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual(m["title"], "WiFi")
        out = jlines(s.handle_line("menu select 1 %d" % m["seq"]))
        self.assertEqual(out[0]["label"], "Sniffer")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["active"], m["running"]), (False, "Sniffer"))
        st = json.loads(s.handle_line("detector status")[0])
        self.assertFalse(st["running"])          # arbitration
        # detector start refused while tool running; back clears it
        bad = json.loads(s.handle_line("detector start")[0])
        self.assertIn("tool running: Sniffer", bad["error"])
        s.handle_line("menu back")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["title"], m["active"]), ("Main Menu", True))
        self.assertTrue(json.loads(
            s.handle_line("detector start")[1])["running"])

    def test_menu_up_down_wrap_and_home(self):
        s = sim()
        s.handle_line("menu up")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual(m["index"], len(m["options"]) - 1)
        s.handle_line("menu down")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual(m["index"], 0)
        s.handle_line("menu home")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual(m["title"], "Main Menu")

    def test_files_crud_and_chunked_write(self):
        s = sim()
        lst = json.loads(s.handle_line(
            "files list littlefs " + self.b64("/"))[0])
        names = {e["name"] for e in lst["entries"]}
        self.assertTrue({"bruce.conf", "notes.txt", "scripts"} <= names)
        # chunked write 1000 bytes in 384B chunks, read back in chunks
        data = bytes(range(256)) * 4
        j = json.loads(s.handle_line("files write_begin littlefs %s %d"
                                     % (self.b64("/big.bin"), len(data)))[0])
        self.assertTrue(j["ok"], j)
        for off in range(0, len(data), 384):
            j = json.loads(s.handle_line(
                "files write_chunk " + self.b64(data[off:off + 384]))[0])
            self.assertTrue(j["ok"], j)
        j = json.loads(s.handle_line("files write_end")[0])
        self.assertEqual(j["size"], len(data))
        got, offset = b"", 0
        while True:
            j = json.loads(s.handle_line("files read littlefs %s %d 384"
                                         % (self.b64("/big.bin"), offset))[0])
            import base64
            got += base64.b64decode(j["data"])
            offset += len(base64.b64decode(j["data"]))
            if j["eof"]:
                break
        self.assertEqual(got, data)
        # mkdir/rename/delete/stat
        self.assertTrue(json.loads(s.handle_line(
            "files mkdir littlefs " + self.b64("/loot"))[0])["ok"])
        self.assertTrue(json.loads(s.handle_line(
            "files rename littlefs %s %s"
            % (self.b64("/loot"), self.b64("/loot2")))[0])["ok"])
        st = json.loads(s.handle_line(
            "files stat littlefs " + self.b64("/loot2"))[0])
        self.assertTrue(st["dir"])
        self.assertTrue(json.loads(s.handle_line(
            "files delete littlefs " + self.b64("/loot2"))[0])["ok"])
        # single-shot write
        j = json.loads(s.handle_line("files write littlefs %s %s"
                                     % (self.b64("/a.txt"),
                                        self.b64("hi")))[0])
        self.assertEqual(j["size"], 2)

    def test_files_traversal_sd_and_write_guards(self):
        s = sim()
        for path in ("../etc", "/a/../../etc", "..", "/.."):
            j = json.loads(s.handle_line(
                "files list littlefs " + self.b64(path))[0])
            self.assertFalse(j["ok"], path)
        j = json.loads(s.handle_line("files list sd " + self.b64("/"))[0])
        self.assertIn("sd not mounted", j["error"])
        j = json.loads(s.handle_line(
            "files delete littlefs " + self.b64("/"))[0])
        self.assertFalse(j["ok"])
        j = json.loads(s.handle_line(
            "files read littlefs %s 0 9999" % self.b64("/notes.txt"))[0])
        self.assertFalse(j["ok"])                # len cap
        j = json.loads(s.handle_line("files write_chunk " + self.b64("x"))[0])
        self.assertIn("no write session", j["error"])
        # writes refused while a tool runs
        m = json.loads(s.handle_line("menu get")[0])
        s.handle_line("menu select 0 %d" % m["seq"])       # WiFi
        m = json.loads(s.handle_line("menu get")[0])
        s.handle_line("menu select 1 %d" % m["seq"])       # Sniffer
        j = json.loads(s.handle_line(
            "files mkdir littlefs " + self.b64("/x"))[0])
        self.assertIn("writes refused", j["error"])

    def test_cfg_get_redacted_full_set_wifi_ap_webui_colors(self):
        s = sim()
        j = json.loads(s.handle_line("cfg get")[0])
        self.assertEqual(j["wifiAp"]["pwd"], "***")
        self.assertEqual(j["wifi"][0]["pwd"], "***")
        j = json.loads(s.handle_line("cfg get full")[0])
        self.assertEqual(j["wifiAp"]["pwd"], "brucenet")
        self.assertEqual(j["wifi"][0]["pwd"], "demo-password")
        # settings alias speaks the same API
        self.assertEqual(json.loads(s.handle_line("settings get")[0])["cmd"],
                         "cfg.get")
        j = json.loads(s.handle_line(
            "cfg set bright " + self.b64("42"))[0])
        self.assertTrue(j["ok"])
        self.assertEqual(json.loads(s.handle_line("cfg get")[0])["bright"], 42)
        j = json.loads(s.handle_line(
            "cfg set bright " + self.b64("999"))[0])
        self.assertFalse(j["ok"])
        j = json.loads(s.handle_line(
            "cfg set startupApp " + self.b64("WebUI"))[0])
        self.assertTrue(j["ok"])
        j = json.loads(s.handle_line(
            "cfg set startupApp " + self.b64("Nope"))[0])
        self.assertFalse(j["ok"])
        # wifi add/list/remove
        s.handle_line("cfg wifi_add %s %s" % (self.b64("Cafe"),
                                              self.b64("hunter2hunter2")))
        wl = json.loads(s.handle_line("cfg wifi_list full")[0])["wifi"]
        self.assertIn({"ssid": "Cafe", "pwd": "hunter2hunter2"}, wl)
        s.handle_line("cfg wifi_remove " + self.b64("Cafe"))
        wl = json.loads(s.handle_line("cfg wifi_list")[0])["wifi"]
        self.assertNotIn("Cafe", [w["ssid"] for w in wl])
        # AP password validation
        j = json.loads(s.handle_line("cfg ap %s %s"
                                     % (self.b64("X"), self.b64("short")))[0])
        self.assertFalse(j["ok"])
        j = json.loads(s.handle_line(
            "cfg ap %s %s" % (self.b64("MyAP"), self.b64("longenough")))[0])
        self.assertTrue(j["ok"])
        j = json.loads(s.handle_line(
            "cfg webui %s %s" % (self.b64("grant"), self.b64("pw")))[0])
        self.assertTrue(j["ok"])
        j = json.loads(s.handle_line("cfg colors 63488 2016 0")[0])
        self.assertTrue(j["ok"])
        j = json.loads(s.handle_line("cfg colors 99999 0 0")[0])
        self.assertFalse(j["ok"])
