"""Negative + positive fixtures for the e2e_menu verdict logic (Muse 00:54 #3).

Builds synthetic TFT binlogs and checks assert_screen produces the right
timeout_class for each failure mode, so the fail-loud paths are proven in CI, not
just the happy path. No board needed. Run:

    python -m unittest tests.sim.test_e2e_menu
"""
import base64
import json
import os
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import e2e_menu  # noqa: E402


def _frame(fn, body=b""):
    return bytes([0xAA, (3 + len(body)) & 0xFF, fn]) + body


def _info(w=240, h=135, rot=1):
    return _frame(99, struct.pack(">HHB", w, h, rot))


def _clear(fg=0):
    return _frame(0, struct.pack(">H", fg))


def _text(x, y, txt, size=2, fg=0xFFFF, bg=0):
    return _frame(14, struct.pack(">HHHHH", x & 0xFFFF, y & 0xFFFF, size, fg, bg) + txt.encode())


def _rect(x, y, w, h, fg=0xFFFF):
    return _frame(1, struct.pack(">HHHHH", x & 0xFFFF, y & 0xFFFF, w & 0xFFFF, h & 0xFFFF, fg))


def _verdict(raw, expect):
    """Write raw to a temp .bin, run the real binscreen + scan_text + assert."""
    fd, path = tempfile.mkstemp(suffix=".bin")
    try:
        os.write(fd, raw)
        os.close(fd)
        tx = e2e_menu.binscreen_json(path)
        everdrawn, had_clear = e2e_menu.scan_text(path)
        return e2e_menu.assert_screen(tx, expect, everdrawn, had_clear)
    finally:
        os.unlink(path)


class VerdictPaths(unittest.TestCase):
    def test_pass_title_in_final(self):
        raw = _info() + _clear() + _text(10, 4, "PCAP SNIFFER") + _text(10, 40, "Packets 0")
        ok, cls, _ = _verdict(raw, ["SNIFFER"])
        self.assertTrue(ok, cls)
        self.assertEqual(cls, "ok")

    def test_pass_title_overdrawn_but_ever_drawn(self):
        # Title drawn, then a fillRect over its row erases it from final state;
        # ever-drawn (since the clear) still has it -> pass. Mirrors WiFi_Sniffer.
        raw = (_info() + _clear() + _text(10, 4, "PCAP SNIFFER")
               + _frame(2, struct.pack(">HHHHH", 0, 0, 240, 20, 0))  # fillRect over the title row
               + _text(10, 40, "Packets 383"))
        ok, cls, detail = _verdict(raw, ["SNIFFER"])
        self.assertTrue(ok, detail)
        self.assertIn("ever-drawn", detail)

    def test_fail_wrong_title(self):
        raw = _info() + _clear() + _text(10, 4, "SOMETHING ELSE")
        ok, cls, _ = _verdict(raw, ["SNIFFER"])
        self.assertFalse(ok)
        self.assertEqual(cls, "no-title")

    def test_fail_blank(self):
        raw = _info() + _clear()  # cleared, nothing drawn
        ok, cls, _ = _verdict(raw, ["ANY"])
        self.assertFalse(ok)
        self.assertEqual(cls, "empty")

    def test_fail_unknown_opcode(self):
        # fn 50 is outside binscreen's table -> errors>0 -> fail loud, even with a
        # valid title also present.
        raw = _info() + _clear() + _frame(50, b"\x00\x00") + _text(10, 4, "PCAP SNIFFER")
        ok, cls, _ = _verdict(raw, ["SNIFFER"])
        self.assertFalse(ok)
        self.assertEqual(cls, "binlog-errors")

    def test_fail_truncated(self):
        # A frame whose size claims more bytes than remain -> binscreen errors>0.
        raw = _info() + _clear() + bytes([0xAA, 40, 14]) + b"\x00\x03"  # size 40, only 2 body bytes
        ok, cls, _ = _verdict(raw, ["ANY"])
        self.assertFalse(ok)
        self.assertEqual(cls, "binlog-errors")

    def test_fail_stale_title_only(self):
        # Title drawn BEFORE the entry clear, nothing matching after it: a stale
        # carry-in from a previous screen must NOT satisfy the assert.
        raw = _info() + _text(10, 4, "PCAP SNIFFER") + _clear() + _text(10, 40, "Packets 0")
        ok, cls, detail = _verdict(raw, ["SNIFFER"])
        self.assertFalse(ok, detail)
        self.assertEqual(cls, "no-title")

    def test_graphics_only_passes_without_expect(self):
        # A spectrum/analyzer draws many marks but no text; with no title expected
        # that is a pass, not an "empty" dead-tool fail.
        raw = _info() + _clear() + b"".join(_rect(i * 10, 40, 8, 30) for i in range(8))
        ok, cls, detail = _verdict(raw, "")
        self.assertTrue(ok, detail)
        self.assertIn("graphics-only", detail)

    def test_graphics_only_with_expect_flags_for_policy(self):
        raw = _info() + _clear() + b"".join(_rect(i * 10, 40, 8, 30) for i in range(8))
        ok, cls, _ = _verdict(raw, ["CHANNEL"])
        self.assertFalse(ok)
        self.assertEqual(cls, "graphics-only")

    def test_graphics_without_entry_keyframe_fails(self):
        # FEW draw ops and NO entry fillScreen: entry is unconfirmed (e.g. a pre-select
        # sliver), so it must NOT pass as graphics-only (Muse #4).
        raw = _info() + b"".join(_rect(i * 10, 40, 8, 30) for i in range(8))
        ok, cls, _ = _verdict(raw, "")
        self.assertFalse(ok)
        self.assertEqual(cls, "no-entry")

    def test_graphics_many_ops_no_keyframe_passes_unanchored(self):
        # MANY draw ops but no entry fillScreen (Channel Analyzer: ~1200 vertical
        # lines, no clear): entry is inferred from volume, accepted but UNANCHORED
        # (Muse 02:11), not folded into DENY/no-entry.
        raw = _info() + b"".join(_rect(i, 40, 2, 30) for i in range(e2e_menu.GRAPHICS_MIN_OPS + 10))
        ok, cls, detail = _verdict(raw, "")
        self.assertTrue(ok, detail)
        self.assertIn("unanchored", detail)

    def test_high_ops_with_text_is_judged_by_text_not_volume(self):
        # Muse 02:20: volume must NOT rescue a wrong TEXT screen (e.g. a parent-menu
        # redraw with >=256 ops). The unanchored path is textless-only, so a
        # text-bearing capture is always judged by its text - a wrong title still
        # FAILs no-title no matter how many draw ops accompany it.
        raw = (_info() + _text(10, 4, "WiFi") +
               b"".join(_rect(i, 40, 2, 30) for i in range(e2e_menu.GRAPHICS_MIN_OPS + 10)))
        ok, cls, _ = _verdict(raw, ["BLUETOOTH"])
        self.assertFalse(ok)
        self.assertEqual(cls, "no-title")

    def test_keyframe_flag(self):
        with_clear = _info() + _clear() + _text(10, 4, "X")
        no_clear = _info() + _text(10, 4, "X")
        fd, p = tempfile.mkstemp(suffix=".bin")
        os.write(fd, with_clear)
        os.close(fd)
        self.assertTrue(e2e_menu.scan_text(p)[1])
        os.unlink(p)
        fd, p = tempfile.mkstemp(suffix=".bin")
        os.write(fd, no_clear)
        os.close(fd)
        self.assertFalse(e2e_menu.scan_text(p)[1])
        os.unlink(p)


class PolicyAnomalyGuard(unittest.TestCase):
    """(b)-lite collision guard wired to opencode's menu_policy.parent_allows /
    ALLOWED_PARENTS: an ENTER/ASSERT label under a KNOWN parent that doesn't list
    it is flagged; unknown parents are permissive; absent map = permissive."""

    def setUp(self):
        self.mp = e2e_menu.menu_policy
        self._saved_map = getattr(self.mp, "ALLOWED_PARENTS", None)
        self._saved_fn = getattr(self.mp, "parent_allows", None)
        # A known-parent map for the tests; parent_allows reads this global.
        self.mp.ALLOWED_PARENTS = {"Main Menu": {"Detector", "WiFi"},
                                   "BLE Devices": {"OnlyThis"}}

    def tearDown(self):
        if self._saved_map is not None:
            self.mp.ALLOWED_PARENTS = self._saved_map
        if self._saved_fn is not None:
            self.mp.parent_allows = self._saved_fn

    def test_permissive_without_parent_allows(self):
        self.mp.parent_allows = None  # function absent -> guard inert
        self.assertIsNone(e2e_menu.policy_anomaly("Detector", {"title": "Main Menu"}, []))

    def test_allowed_child_passes(self):
        self.assertIsNone(e2e_menu.policy_anomaly("Detector", {"title": "Main Menu"}, []))

    def test_unexpected_child_under_known_parent_flagged(self):
        # A scanned device named like an allowlisted tool, found under a KNOWN menu
        # that doesn't list it, must be flagged (and never selected).
        r = e2e_menu.policy_anomaly("Detector", {"title": "BLE Devices"}, ["BLE"])
        self.assertIsNotNone(r)
        self.assertIn("policy-anomaly", r)

    def test_unknown_parent_is_permissive(self):
        # opencode's design: unknown parents default to allowed so menus can evolve.
        self.assertIsNone(e2e_menu.policy_anomaly("Detector", {"title": "Some New Menu"}, []))

    def test_parent_identity_is_snap_title_not_entered_label(self):
        # Parent identity = the MENU'S OWN TITLE, not the label we entered to reach
        # it - the key convention parent_allows expects (keyed by menu title).
        # "Main Menu" is known and lists "Detector", so title-keyed -> allowed:
        self.assertIsNone(
            e2e_menu.policy_anomaly("Detector", {"title": "Main Menu"}, ["entered-label"]))
        # Under a known parent that does NOT list it, title-keyed -> flagged:
        self.assertIsNotNone(
            e2e_menu.policy_anomaly("Detector", {"title": "BLE Devices"}, ["Main Menu"]))


class RealPolicyMap(unittest.TestCase):
    """Against opencode's REAL ALLOWED_PARENTS (not monkeypatched): the motivating
    collision case must be caught, and legit children must pass."""

    def test_ble_tool_under_wifi_parent_is_flagged(self):
        pa = getattr(e2e_menu.menu_policy, "parent_allows", None)
        if not callable(pa):
            self.skipTest("menu_policy.parent_allows not present")
        # The exact failure that motivated the map: a BLE tool captured under a
        # WiFi parent must be rejected.
        self.assertFalse(pa("WiFi", "BLE Scan"))
        # ...while a real WiFi child passes, and BLE's own children pass under BLE.
        self.assertTrue(pa("WiFi", "Sniffer"))
        self.assertTrue(pa("BLE", "BLE Scan"))
        # Unknown parent is permissive (menus can evolve).
        self.assertTrue(pa("Some Unlisted Submenu", "Anything"))


def _screen_line(raw):
    """One serial line as the board emits a screen frame: a compact JSON screen
    event. Compact separators matter - _parse_screen matches `"ev":"screen"` with
    no spaces, exactly as the firmware emits it."""
    return json.dumps({"ev": "screen", "data": base64.b64encode(raw).decode()},
                      separators=(",", ":"))


class _FakeBoard:
    """Scripted board for capture_tool: each drain() pops the next list of serial
    lines. The first drain ends the pre-select flush (returns []); the rest feed the
    capture loop. No real port, no sleeps."""

    def __init__(self, drain_returns, menu=None):
        self._q = list(drain_returns)
        self._menu = menu  # snapshot returned by menu_get (fresh seq), or None
        self.sent = []
        self.written = []
        self.s = self  # board.s.write / board.s.flush

    def send(self, cmd, wait=0.0):
        self.sent.append(cmd)

    def menu_get(self, retries=8):
        return self._menu

    def drain(self, secs=0.0):
        return self._q.pop(0) if self._q else []

    def write(self, data):
        self.written.append(data)

    def flush(self):
        pass


class CaptureToolPaths(unittest.TestCase):
    """Drive capture_tool directly (Muse 01:57 #1b): the post-title settle chunk,
    SERIAL-DIED right after the title, and the cap-without-title path - also guards
    the 6-tuple return arity."""

    SNAP = {"options": [{"label": "Sniffer", "n": 1}], "seq": 1}
    TITLE = _info() + _clear() + _text(10, 4, "PCAP SNIFFER")

    def test_title_then_alive_passes(self):
        board = _FakeBoard([
            [],                                        # flush
            [_screen_line(self.TITLE)],                # title appears
            [_screen_line(_text(10, 40, "Packets 5"))],  # settle chunk: still alive
        ])
        raw, noise, dead, found, capped, cs, diag = e2e_menu.capture_tool(
            board, self.SNAP, "Sniffer", ["SNIFFER"], settle_s=0.3, max_s=2.0)
        self.assertTrue(found)
        self.assertFalse(dead)
        self.assertFalse(capped)
        ever, _ = e2e_menu._scan_bytes(raw)
        self.assertIn("SNIFFER", ever.upper())

    def test_title_then_serial_dies_is_caught(self):
        board = _FakeBoard([
            [],
            [_screen_line(self.TITLE)],                # title appears...
            ["SERIAL-DIED: port closed"],             # ...then crashes in settle chunk
        ])
        raw, noise, dead, found, capped, cs, diag = e2e_menu.capture_tool(
            board, self.SNAP, "Sniffer", ["SNIFFER"], settle_s=0.3, max_s=2.0)
        self.assertTrue(dead)  # a crash right after the title is NOT a silent pass

    def test_death_before_title_is_dead_not_capped(self):
        # SERIAL-DIED during the poll BEFORE any title: the in-loop dead check
        # short-circuits, so it returns dead - never capped (Muse 02:04 #1).
        board = _FakeBoard([
            [],
            ["SERIAL-DIED: port closed"],
        ])
        raw, noise, dead, found, capped, cs, diag = e2e_menu.capture_tool(
            board, self.SNAP, "Sniffer", ["SNIFFER"], settle_s=0.3, max_s=2.0)
        self.assertTrue(dead)
        self.assertFalse(capped)

    def test_select_uses_fresh_seq_not_stale_snapshot(self):
        # The stale-seq bug: parent_snap's seq (1) predates the flush; capture_tool
        # must re-fetch and select with the FRESH seq (99) so the firmware doesn't
        # reject it and sit on the parent menu (opencode's HW finding).
        board = _FakeBoard(
            [[], [_screen_line(self.TITLE)], [_screen_line(_text(10, 40, "x"))]],
            menu={"options": [{"label": "Sniffer", "n": 1}], "seq": 99})
        stale_snap = {"options": [{"label": "Sniffer", "n": 1}], "seq": 1}
        e2e_menu.capture_tool(board, stale_snap, "Sniffer", ["SNIFFER"],
                              settle_s=0.3, max_s=2.0)
        sel = [w for w in board.written if b"menu select" in w]
        self.assertTrue(sel)
        self.assertIn(b"menu select 1 99", sel[0])   # fresh seq 99, not stale 1

    def test_select_falls_back_to_snapshot_seq_if_menu_get_none(self):
        # If menu_get returns nothing, fall back to the snapshot seq (old behaviour).
        board = _FakeBoard(
            [[], [_screen_line(self.TITLE)], [_screen_line(_text(10, 40, "x"))]], menu=None)
        stale_snap = {"options": [{"label": "Sniffer", "n": 1}], "seq": 7}
        e2e_menu.capture_tool(board, stale_snap, "Sniffer", ["SNIFFER"],
                              settle_s=0.3, max_s=2.0)
        sel = [w for w in board.written if b"menu select" in w]
        self.assertIn(b"menu select 1 7", sel[0])

    def test_diag_reports_select_ok_and_fresh_seq(self):
        # The firmware's okCmd reply is scanned from the stream; seq_src=fresh when
        # menu_get supplied the seq. This is what makes a capped capture interpretable.
        ok = '{"ok":true,"cmd":"menu.select","n":1,"label":"Sniffer"}'
        board = _FakeBoard(
            [[], [ok, _screen_line(self.TITLE)], [_screen_line(_text(10, 40, "x"))]],
            menu={"options": [{"label": "Sniffer", "n": 1}], "seq": 99})
        snap = {"options": [{"label": "Sniffer", "n": 1}], "seq": 1}
        _, _, _, _, _, _, diag = e2e_menu.capture_tool(
            board, snap, "Sniffer", ["SNIFFER"], settle_s=0.3, max_s=2.0)
        self.assertEqual(diag["select"], "ok")
        self.assertEqual(diag["seq_src"], "fresh")

    def test_diag_reports_stale_seq_reject_and_fallback(self):
        # menu_get returns nothing -> fallback seq; the firmware rejects it -> the
        # fail reply is surfaced verbatim, and the capture is (correctly) capped.
        stale = '{"ok":false,"cmd":"menu.select","error":"stale seq, menu changed"}'
        board = _FakeBoard([[], [stale], [stale]], menu=None)
        snap = {"options": [{"label": "Sniffer", "n": 1}], "seq": 7}
        _, _, _, _, capped, _, diag = e2e_menu.capture_tool(
            board, snap, "Sniffer", ["SNIFFER"], settle_s=0.2, max_s=0.6)
        self.assertEqual(diag["select"], "stale seq, menu changed")
        self.assertEqual(diag["seq_src"], "fallback")
        self.assertTrue(capped)  # rejected select -> no title -> capped

    def test_diag_no_reply_when_firmware_silent(self):
        # No menu.select line in the stream -> "no-reply" (distinguishes a silent
        # board from a parsed ok/fail).
        board = _FakeBoard(
            [[], [_screen_line(self.TITLE)], [_screen_line(_text(10, 40, "x"))]],
            menu={"options": [{"label": "Sniffer", "n": 1}], "seq": 5})
        snap = {"options": [{"label": "Sniffer", "n": 1}], "seq": 5}
        _, _, _, _, _, _, diag = e2e_menu.capture_tool(
            board, snap, "Sniffer", ["SNIFFER"], settle_s=0.3, max_s=2.0)
        self.assertEqual(diag["select"], "no-reply")

    def test_title_never_appears_is_capped(self):
        board = _FakeBoard([
            [],
            [_screen_line(_info() + _clear() + _text(10, 4, "WiFi"))],  # wrong/setup screen
        ])
        raw, noise, dead, found, capped, cs, diag = e2e_menu.capture_tool(
            board, self.SNAP, "Sniffer", ["BLUETOOTH"], settle_s=0.2, max_s=0.6)
        self.assertFalse(dead)
        self.assertTrue(capped)  # hit the cap without the title = hang/slow-setup


if __name__ == "__main__":
    unittest.main()
