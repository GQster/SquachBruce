#!/usr/bin/env python3
"""Simulator behaviour tests (deterministic, virtual clock)."""
import json
import os
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simulator import BoardSimulator, CRACK_HASH, parse_mac_sscanf  # noqa: E402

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
             '"filter":"med","count":0,"hunting":false,'
             '"radio":{"bleUp":false,"wifiUp":false,"canRun":"both",'
             '"owner":"none","reason":"ok","dmaLargest":59380}}'])

    def test_one_radio_runs_the_picked_one(self):
        # Both radios fit: a pick changes nothing.
        s = sim()
        s.handle_line("detector start ble")
        r = jlines(s.handle_line("detector status"))[0]["radio"]
        self.assertTrue(r["bleUp"] and r["wifiUp"])
        # They don't fit: only the picked one runs, and only it finds things.
        s = BoardSimulator({"coexist": False, "detections": [
            {"mac": "AA:00:00:00:00:01", "type": "FLOCK", "conf": "high",
             "rssi": -50, "ch": 6, "ble": False, "name": "", "vendor": "v"},
            {"mac": "AA:00:00:00:00:02", "type": "TILE", "conf": "high",
             "rssi": -50, "ch": 0, "ble": True, "name": "", "vendor": "v"}]})
        s.handle_line("detector start wifi")
        seen = [e["type"] for e in jlines(s.advance(1000)) if e.get("ev") == "detect"]
        self.assertEqual(seen, ["FLOCK"])
        ok, st = jlines(s.handle_line("detector radio ble"))
        self.assertEqual(ok, {"ok": True, "cmd": "radio"})
        self.assertTrue(st["running"] and st["radio"]["bleUp"])
        self.assertFalse(st["radio"]["wifiUp"])
        seen = [e["type"] for e in jlines(s.advance(1000)) if e.get("ev") == "detect"]
        self.assertEqual(seen, ["TILE"])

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
             'radio <wifi|ble>|filter <high|med|low>|hunt <mac|off>|stream <on|off>"}'])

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
                         ["FLOCK", "AIRTAG", "CAMERA", "AXON", "DRONE", "HACKER"])
        self.assertEqual(json.loads(
            s.handle_line("detector status")[0])["count"], 6)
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
                         ["WiFi", "BLE"])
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
        out = jlines(s.handle_line("menu select 3 %d" % m["seq"]))
        self.assertEqual(out[0]["label"], "Sniffer")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["active"], m["running"]), (False, "Sniffer"))
        st = json.loads(s.handle_line("detector status")[0])
        self.assertFalse(st["running"])          # arbitration
        # detector start refused while tool running; back exits the
        # tool to its parent menu (WiFi), NOT home
        bad = json.loads(s.handle_line("detector start")[0])
        self.assertIn("tool running: Sniffer", bad["error"])
        s.handle_line("menu back")
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["title"], m["active"]), ("WiFi", True))
        s.handle_line("menu back")          # one more level up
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

    def test_menu_back_one_level_home_straight_to_main(self):
        s = sim()
        def menu():
            return json.loads(s.handle_line("menu get")[0])
        def select(label):
            m = menu()
            labels = [o["label"] for o in m["options"]]
            s.handle_line("menu select %d %d" % (labels.index(label),
                                                 m["seq"]))
            return menu()
        # 3 levels deep: Main -> WiFi -> Config -> Display & UI
        self.assertEqual(select("WiFi")["title"], "WiFi")
        self.assertEqual(select("Config")["title"], "Config")
        m = select("Display & UI")
        self.assertEqual((m["active"], m["running"]),
                         (False, "Display & UI"))
        s.handle_line("menu back")          # tool -> parent menu
        self.assertEqual(menu()["title"], "Config")
        s.handle_line("menu back")          # parent
        self.assertEqual(menu()["title"], "WiFi")
        s.handle_line("menu back")          # grandparent
        self.assertEqual(menu()["title"], "Main Menu")
        s.handle_line("menu back")          # at main: stays
        self.assertEqual(menu()["title"], "Main Menu")
        # Home from deep in one press, stack cleared
        select("WiFi"); select("Config"); select("Power Menu")
        s.handle_line("menu home")
        self.assertEqual((menu()["title"], menu()["active"]),
                         ("Main Menu", True))
        self.assertEqual(s.menu_stack, [])
        # Selecting the firmware "Back" entry pops one level too
        select("WiFi"); select("Config")
        self.assertEqual(select("Back")["title"], "WiFi")
        # Panel tool from submenu: back exits to that submenu
        select("Config")
        s.handle_line("menu back")
        self.assertEqual(menu()["title"], "WiFi")
        m = select("Evil Portal")
        self.assertEqual((m["active"], m["running"]),
                         (False, "Evil Portal"))
        s.handle_line("menu back")
        self.assertEqual((menu()["title"], menu()["active"]),
                         ("WiFi", True))
        s.handle_line("menu home")
        self.assertEqual(menu()["title"], "Main Menu")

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


def parse_binlog(data):
    """Minimal tft_logger packet walk for assertions."""
    ops, off = [], 0
    while off < len(data):
        assert data[off] == 0xAA, "packet header at %d" % off
        size, fn = data[off + 1], data[off + 2]
        assert 3 <= size <= len(data) - off, "packet size at %d" % off
        ops.append((fn, data[off + 3:off + size]))
        off += size
    return ops


class TestScreenAndTools(unittest.TestCase):
    """screen stream/get + tool panels (protocol contract)."""

    def test_screen_get_shape_and_binlog(self):
        import base64
        s = sim()
        j = json.loads(s.handle_line("screen get")[0])
        self.assertEqual(list(j.keys()),
                         ["ok", "cmd", "seq", "w", "h", "data"])
        self.assertTrue(j["ok"])
        self.assertEqual(j["cmd"], "screen.get")
        self.assertEqual((j["w"], j["h"]), (240, 135))
        ops = parse_binlog(base64.b64decode(j["data"]))
        self.assertEqual(ops[0][0], 99)                    # SCREEN_INFO
        self.assertEqual(ops[0][1][:4], bytes([0, 240, 0, 135]))
        self.assertEqual(ops[1][0], 0)                     # fill screen
        texts = [body[10:].decode() for fn, body in ops if fn == 16]
        self.assertTrue(any("Main Menu" in t for t in texts), texts)
        self.assertTrue(any(t == "WiFi" for t in texts), texts)
        j2 = json.loads(s.handle_line("screen get")[0])
        self.assertGreater(j2["seq"], j["seq"])            # seq monotonic
        bad = json.loads(s.handle_line("screen bogus")[0])
        self.assertFalse(bad["ok"])

    def test_screen_stream_events_only_when_on_and_changed(self):
        s = sim()
        self.assertEqual(s.advance(2000), [])              # stream off
        out = jlines(s.handle_line("screen stream on"))
        self.assertEqual(out[0]["cmd"], "screen.stream")
        self.assertTrue(out[0]["stream"])
        self.assertEqual(out[1]["ev"], "screen")           # first frame
        self.assertEqual(s.advance(2000), [])              # unchanged menu
        s.handle_line("menu down")                         # screen changes
        evs = [j for j in jlines(s.advance(10)) if j.get("ev") == "screen"]
        # (event may already ride the menu reply; either way exactly one)
        out = jlines(s.handle_line("screen stream off"))
        self.assertFalse(out[0]["stream"])
        s.handle_line("menu down")
        self.assertEqual(
            [j for j in jlines(s.advance(1000)) if j.get("ev") == "screen"],
            [])
        bad = json.loads(s.handle_line("screen stream maybe")[0])
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["cmd"], "screen.stream")

    def test_tool_start_status_stop_arbitration(self):
        s = sim()
        st = json.loads(s.handle_line("tool status")[0])
        self.assertEqual((st["cmd"], st["running"]), ("tool.status", False))
        s.handle_line("detector start")
        out = jlines(s.handle_line("tool start sniffer"))
        self.assertEqual(out[0]["cmd"], "tool.start")
        self.assertTrue(out[0]["running"])
        self.assertIn("detector stopped", out[0]["hint"])
        ev = [j for j in out if j.get("ev") == "tool"]
        self.assertEqual(len(ev), 1)
        self.assertEqual((ev[0]["tool"], ev[0]["running"]),
                         ("sniffer", True))
        det = json.loads(s.handle_line("detector status")[0])
        self.assertFalse(det["running"])                   # arbitration
        bad = json.loads(s.handle_line("detector start")[0])
        self.assertIn("tool running: Sniffer", bad["error"])
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["active"], m["running"]), (False, "Sniffer"))
        out = jlines(s.handle_line("tool stop"))
        self.assertEqual((out[0]["cmd"], out[0]["running"]),
                         ("tool.stop", False))
        self.assertTrue(any(j.get("ev") == "tool" and not j["running"]
                            for j in out))
        m = json.loads(s.handle_line("menu get")[0])
        self.assertEqual((m["title"], m["active"]), ("Main Menu", True))
        # stop is idempotent; unknown tool rejected
        self.assertTrue(json.loads(s.handle_line("tool stop")[0])["ok"])
        bad = json.loads(s.handle_line("tool start bogus")[0])
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["cmd"], "tool.start")

    def test_panel_event_shapes_and_streams(self):
        s = sim()
        shapes = {
            "sdr": lambda j: (len(j["bins"]) == 128
                              and all(0 <= b <= 100 for b in j["bins"])
                              and isinstance(j["freqMHz"], float)),
            "channel": lambda j: (len(j["load"]) == len(j["peak"])
                                  == len(j["rssi"]) == 11
                                  and 1 <= j["ch"] <= 11),
            "sniffer": lambda j: all(k in j for k in (
                "packets", "eapol", "handshakes", "deauth", "channel",
                "mode", "beacons")),
            "evilportal": lambda j: (j["ssid"] and isinstance(j["clients"], int)
                                     and isinstance(j["victims"], int)
                                     and isinstance(j["creds"], list)),
            "ble": lambda j: (len(j["devices"]) >= 3 and all(
                set(d) == {"name", "mac", "rssi"} for d in j["devices"])),
        }
        for name, shape in shapes.items():
            out = jlines(s.handle_line("tool start " + name))
            ev = [j for j in out if j.get("ev") == "tool"][0]
            self.assertEqual(ev["tool"], name)
            self.assertTrue(shape(ev), name)
            # ~4 Hz stream while running, even with detector stopped
            evs = [j for j in jlines(s.advance(1000))
                   if j.get("ev") == "tool"]
            self.assertEqual(len(evs), 4, name)
            self.assertTrue(all(shape(j) for j in evs), name)
            s.handle_line("tool stop")
            self.assertEqual(
                [j for j in jlines(s.advance(1000))
                 if j.get("ev") == "tool"], [], name)

    def test_sniffer_counters_rise_evil_creds_appear(self):
        s = sim()
        s.handle_line("tool start sniffer")
        evs = [j for j in jlines(s.advance(2000)) if j.get("ev") == "tool"]
        self.assertGreater(evs[-1]["packets"], evs[0]["packets"])
        self.assertGreater(evs[-1]["beacons"], evs[0]["beacons"])
        s.handle_line("tool start evilportal")
        evs = [j for j in jlines(s.advance(5000)) if j.get("ev") == "tool"]
        self.assertEqual(evs[0]["creds"], [])
        self.assertTrue(evs[-1]["creds"])
        self.assertIn("password", evs[-1]["creds"][0])
        self.assertGreater(evs[-1]["clients"], 0)

    def test_tool_set_freq_only_sdr(self):
        s = sim()
        bad = json.loads(s.handle_line("tool set freq_up 1")[0])
        self.assertFalse(bad["ok"])                        # nothing running
        s.handle_line("tool start sdr")
        j = json.loads(s.handle_line("tool set freq_up 1")[0])
        self.assertEqual((j["cmd"], j["freqMHz"]), ("tool.set", 434.02))
        j = json.loads(s.handle_line("tool set freq_down 2")[0])
        self.assertEqual(j["freqMHz"], 433.82)
        ev = [x for x in jlines(s.handle_line("tool set freq_up 1"))
              if x.get("ev") == "tool"]
        self.assertEqual(ev[0]["freqMHz"], 433.92)
        bad = json.loads(s.handle_line("tool set volume 3")[0])
        self.assertFalse(bad["ok"])
        s.handle_line("tool start ble")
        bad = json.loads(s.handle_line("tool set freq_up 1")[0])
        self.assertFalse(bad["ok"])                        # not sdr panel

    def test_menu_launch_panel_and_back_stops_it(self):
        s = sim()
        s.handle_line("menu stream on")
        m = json.loads(s.handle_line("menu get")[0])
        s.handle_line("menu select 0 %d" % m["seq"])       # WiFi
        m = json.loads(s.handle_line("menu get")[0])
        labels = [o["label"] for o in m["options"]]
        self.assertIn("Main Menu", labels)                 # firmware data
        out = jlines(s.handle_line(
            "menu select %d %d" % (labels.index("Evil Portal"), m["seq"])))
        self.assertTrue(any(j.get("ev") == "tool"
                            and j["tool"] == "evilportal" for j in out))
        st = json.loads(s.handle_line("tool status")[0])
        self.assertEqual((st["tool"], st["running"]),
                         ("evilportal", True))
        out = jlines(s.handle_line("menu back"))
        self.assertTrue(any(j.get("ev") == "tool" and not j["running"]
                            for j in out))
        st = json.loads(s.handle_line("tool status")[0])
        self.assertFalse(st["running"])

    def test_screen_mirror_shows_tool_and_image_packet(self):
        import base64
        s = sim()
        s.handle_line("screen stream on")
        out = jlines(s.handle_line("tool start ble"))
        frames = [j for j in out if j.get("ev") == "screen"]
        self.assertEqual(len(frames), 1)
        ops = parse_binlog(base64.b64decode(frames[0]["data"]))
        fns = [fn for fn, _ in ops]
        self.assertIn(18, fns)                             # image packet
        texts = [body[10:].decode() for fn, body in ops if fn == 16]
        self.assertTrue(any("BLE Scan" in t for t in texts), texts)
        # streamed frames keep coming while the tool screen changes
        evs = [j for j in jlines(s.advance(1000)) if j.get("ev") == "screen"]
        self.assertEqual(len(evs), 4)
        seqs = [j["seq"] for j in evs]
        self.assertEqual(seqs, sorted(seqs))


class TestCrack(unittest.TestCase):
    """Crack tab JSON API (phone_commands.cpp crackCallback +
    crack_capture.cpp) mirrored by the simulator."""

    def test_scan_shape(self):
        s = sim()
        j = json.loads(s.handle_line("crack scan")[0])
        self.assertEqual(j["cmd"], "crack.scan")
        self.assertEqual(j["count"], len(j["aps"]))
        self.assertTrue(j["aps"])
        self.assertEqual(list(j["aps"][0].keys()),
                         ["ssid", "bssid", "rssi", "channel", "auth"])

    def test_capture_progress_status_and_export(self):
        import base64
        s = sim()
        j = json.loads(s.handle_line(
            "crack start AA:BB:CC:DD:EE:01 6 off "
            + base64.b64encode(b"HomeWiFi").decode())[0])
        self.assertTrue(j["ok"])
        self.assertFalse(j["deauth"])
        st = json.loads(s.handle_line("crack status")[0])
        self.assertTrue(st["running"])
        self.assertEqual(st["bssid"], "AA:BB:CC:DD:EE:01")
        self.assertEqual(st["ssid"], "HomeWiFi")
        self.assertEqual(st["hash"], "")
        # live events + M1/M2/handshake after a few seconds
        evs = jlines(s.advance(3000))
        self.assertTrue(any(e.get("ev") == "crack" for e in evs))
        st = json.loads(s.handle_line("crack status")[0])
        self.assertTrue(st["m1"] and st["m2"] and st["handshake"])
        self.assertEqual(st["eapol"], 2)
        self.assertTrue(st["hash"].startswith("WPA*02*"))
        # export returns the same line + filename
        ex = json.loads(s.handle_line("crack export")[0])
        self.assertEqual(ex["hash"], st["hash"])
        self.assertTrue(ex["filename"].endswith(".hc22000"))
        # stop keeps the captured material available
        j = json.loads(s.handle_line("crack stop")[0])
        self.assertFalse(j["running"])
        self.assertTrue(json.loads(s.handle_line("crack export")[0])["ok"])

    def test_deauth_off_by_default_and_toggle(self):
        s = sim()
        s.handle_line("crack start AA:BB:CC:DD:EE:01 6")
        self.assertFalse(json.loads(s.handle_line("crack status")[0])["deauth"])
        j = json.loads(s.handle_line("crack deauth on")[0])
        self.assertTrue(j["deauth"])
        s.advance(2000)
        st = json.loads(s.handle_line("crack status")[0])
        self.assertTrue(st["deauth"])
        self.assertGreater(st["deauthSent"], 0)
        self.assertFalse(json.loads(s.handle_line("crack deauth off")[0])["deauth"])

    def test_errors(self):
        s = sim()
        j = json.loads(s.handle_line("crack export")[0])
        self.assertFalse(j["ok"])
        self.assertIn("nothing captured", j["error"])
        j = json.loads(s.handle_line("crack start AA:BB:CC:DD:EE:01 999 off")[0])
        self.assertFalse(j["ok"])
        self.assertIn("channel 1..196", j["error"])
        self.assertFalse(json.loads(s.handle_line("crack deauth maybe")[0])["ok"])

    def test_detector_start_stops_capture(self):
        s = sim()
        s.handle_line("crack start AA:BB:CC:DD:EE:01 6")
        s.handle_line("detector start")
        self.assertFalse(json.loads(s.handle_line("crack status")[0])["running"])

    def test_demo_hash_is_a_real_handshake(self):
        # The embedded demo line must stay a valid M2 handshake for
        # SSID HomeWiFi / password sunshine (page quick check relies on it).
        import hashlib
        import hmac
        f = CRACK_HASH.split("*")
        eapol = bytes.fromhex(f[7])
        self.assertEqual(len(eapol), 99)
        snonce = eapol[17:49]
        pmk = hashlib.pbkdf2_hmac("sha1", b"sunshine",
                                 bytes.fromhex(f[5]), 4096, 32)
        ap, sta = bytes.fromhex(f[3]), bytes.fromhex(f[4])
        anonce = bytes.fromhex(f[6])
        data = (min(ap, sta) + max(ap, sta)
                + min(anonce, snonce) + max(anonce, snonce))
        ptk = hmac.new(pmk, b"Pairwise key expansion\x00" + data + b"\x00",
                       hashlib.sha1).digest()
        mic = hmac.new(ptk[:16], eapol, hashlib.sha1).digest()[:16].hex()
        self.assertEqual(mic, f[2])
