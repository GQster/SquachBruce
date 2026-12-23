"""e2e_menu.py - walk the board's menus, capture each screen, assert its text.

Harness owner: Claude (code). It consumes the pieces opencode owns:
  * serial_io.Board      - the serial quirks (DTR on / RTS off, JSON-per-line,
                           menu snapshots, sys reboot + reconnect, SERIAL-DIED).
  * menu_policy.decide   - default-deny allowlist: enter | assert | deny.
  * binscreen.py --json  - the semantic screen transcript to assert against.

Design rules (from Muse's hazard review, 2026-12-23):
  1. SAFE BY DEFAULT. menu_policy is default-deny: a leaf is launched only if it
     is on the ASSERT list (passive/read-only tools). Every other entry is
     recorded as skip with a reason and is NEVER selected, so an attack/AP/HID/
     prompt tool cannot be launched by this walker.
  2. Structural assertions, not pixels: a tool must paint one of its expected
     title substrings within the capture window (polled up to CAPTURE_MAX_S).
     Volatile content (RSSI, counts) is ignored, so a quiet room is not a failure.
  3. Fail loud: a binlog binscreen reports with errors>0 (unknown opcode /
     malformed) fails the screen; an empty transcript (no keyframe / dead tool)
     fails too - it is not blessed.
  4. Reboot recovery records the pre-reboot screen + a timeout class
     (no-title / empty / serial-dead) before rebooting, so a wedged tool is
     distinguishable from one that never started.
  5. COM8 discipline: a lock file is claimed before any serial I/O and released
     at the end; the harness refuses to start if the lock is already held. This
     complements the human toolUsage lock lines.

Usage:
  live:    python e2e_menu.py [--port COM8] [--out report.json] [--max-depth 4]
  replay:  python e2e_menu.py --replay captures/   # no board; assert over .bin
"""
import argparse
import base64
import json
import os
import subprocess
import sys
import time

import menu_policy  # pure module, no serial

try:  # keep box-drawing / unicode out of a cp1252 console's way
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
CAP_DIR = os.path.join(HERE, "captures")
LOCK = os.path.join(HERE, ".board.lock")
BINSCREEN = os.path.join(HERE, "binscreen.py")
# No-title tools capture for CAPTURE_SETTLE_S; title-bearing tools poll up to
# CAPTURE_MAX_S for the expected title (stop early once it appears), so a slow
# setup phase (BLE scan tears WiFi down first) is not missed by too short a window.
CAPTURE_SETTLE_S = 5.0
CAPTURE_MAX_S = 15.0
POLL_CHUNK_S = 1.5  # drain granularity; also the post-title settle window
# A textless graphics screen with no entry fillScreen is accepted only above this
# many draw ops - far more than any menu or pre-select leak (a menu redraw is tens
# of ops; a spectrum/waterfall tool is >1000). Below it, no-keyframe stays no-entry.
GRAPHICS_MIN_OPS = 256
MAX_DEPTH = 4


# ======================= binscreen assertion =========================
def binscreen_json(bin_path):
    r = subprocess.run([sys.executable, BINSCREEN, bin_path, "--json"],
                       capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        return {"error": "binscreen rc=%d: %s" % (r.returncode, r.stderr.strip()[:200])}
    try:
        return json.loads(r.stdout)
    except Exception as e:
        return {"error": "binscreen json parse: %s" % e}


class BoardDied(Exception):
    """Serial port died mid-walk: stop, but still write the report."""


TEXT_FNS = (14, 15, 16, 17)  # drawString / drawCentreString variants


def _scan_bytes(data):
    """Core of scan_text, over a bytes buffer (so a live capture can poll it).
    Returns (text drawn since the entry keyframe, had_clear)."""
    out, off, had_clear = [], 0, False
    while off + 3 <= len(data):
        if data[off] != 0xAA:
            off += 1
            continue
        size, fn = data[off + 1], data[off + 2]
        if size < 3 or off + size > len(data):
            break
        if fn == 0 and not had_clear:
            # First fillScreen = the entry keyframe: drop any stale text carried
            # in from a previous screen, then accumulate this screen's content.
            # Only the FIRST clear resets - a title is drawn once at entry and
            # live tools issue later full redraws without repainting it, so
            # resetting on every clear would lose the title.
            out, had_clear = [], True
        body = data[off + 3:off + size]
        if fn in TEXT_FNS and len(body) >= 10:
            t = body[10:].decode("utf-8", "replace").replace("\n", " ").strip()
            if t:
                out.append(t)
        off += size
    return " | ".join(out), had_clear


def scan_text(bin_path):
    """Text drawn on the CURRENT screen (since the entry keyframe), joined, plus
    whether a fillScreen was seen. A title is drawn once on entry and may be
    overdrawn by live content (packet counts, RSSI), so a title assertion checks
    'drawn since the entry clear', not binscreen's final state. Resetting on the
    first fillScreen also drops a stale title carried in from a previous screen
    (Muse 00:54 #2). Frame layout matches capture_screen.py: 0xAA, size, fn, then
    x,y,size,fg,bg (10 bytes) and utf-8. Returns (text, had_clear)."""
    try:
        with open(bin_path, "rb") as f:
            data = f.read()
    except OSError:
        return "", False
    return _scan_bytes(data)


def assert_screen(tx, expect, everdrawn="", had_clear=True):
    """Verdict for one capture. expect: a substring, a list of substrings (ANY
    match passes), or falsy (only a non-blank, clean capture is required).
    `everdrawn`/`had_clear` come from scan_text() of the same .bin. Returns
    (ok, class, detail)."""
    if "error" in tx:
        return False, "serial-dead" if "SERIAL-DIED" in str(tx) else "no-render", tx["error"]
    if tx.get("errors", 0) > 0:
        return False, "binlog-errors", "binscreen errors=%d (unknown opcode / malformed)" % tx["errors"]
    final = " | ".join(l["text"] for l in tx.get("lines", []))
    wants = expect if isinstance(expect, (list, tuple)) else ([expect] if expect else [])
    if not final.strip() and not everdrawn.strip():
        # Distinguish a graphics-only tool (drew marks but no text, e.g. a
        # spectrum/analyzer) from a truly dead/blank screen (no draw ops). The
        # former passes when no title is expected, and is flagged for policy
        # reclassification when one is; the latter is the dead-tool fail-loud.
        ops = tx.get("ops", 0)
        if ops > 5:
            if wants:
                # A title was expected but nothing textual was drawn at all.
                return False, "graphics-only", "no text, %d draw ops (graphics-only? expected %r)" % (ops, list(wants))
            if had_clear:
                # Entry proven (an entry keyframe + a screenful of marks after it), but
                # this does NOT assert liveness; a frame-change check needs a 2-capture
                # diff (follow-up). Labelled honestly so it does not read as a full pass.
                return True, "ok", "graphics-only: %d ops, entry keyframe present (liveness not asserted)" % ops
            if ops >= GRAPHICS_MIN_OPS:
                # No entry fillScreen, but far more draw ops than any menu/leak -> an
                # active graphics tool that does not clear on entry (Channel Analyzer:
                # ~1200 vertical lines). Accept, but mark UNANCHORED so entry-by-volume
                # (not keyframe) is visible in the report (Muse 02:11 "drew but
                # unanchored"), never folded silently into DENY.
                return True, "ok", "graphics-only (unanchored): %d ops, no entry keyframe" % ops
            # Few ops, no keyframe: could be a pre-select sliver, not the tool.
            return False, "no-entry", "%d draw ops but no entry fillScreen - entry unconfirmed" % ops
        return False, "empty", "no draw ops (dead tool / no keyframe)"
    if wants:
        fin_hit = any(str(w).lower() in final.lower() for w in wants)
        ever_hit = any(str(w).lower() in everdrawn.lower() for w in wants)
        if not (fin_hit or ever_hit):
            return False, "no-title", "expected any of %r; final=%r" % (list(wants), final[:140])
        # Record WHERE it matched so a weaker ever-drawn hit (title overdrawn by
        # live content) or a log-line false-pass is visible in the report.
        src = "final" if fin_hit else "ever-drawn"
        return True, "ok", "match=%s | %s" % (src, (final or everdrawn)[:130])
    return True, "ok", (final or everdrawn)[:160]


# ===================== live board orchestration ======================
def _parse_screen(lines):
    """Split drained lines into (raw binlog bytes, noise, dead). `dead` is True if
    the port reported SERIAL-DIED, a hard failure, not merely empty output."""
    raw, noise, dead = bytearray(), [], False
    for x in lines:
        if '"ev":"screen"' in x:
            try:
                j = json.loads(x[x.find("{"):])
                raw += base64.b64decode(j.get("data") or "")
            except Exception:
                pass
        elif x.startswith("SERIAL-DIED"):
            dead = True
            noise.append(x)
        elif not x.lstrip().startswith("{"):
            noise.append(x)
    return bytes(raw), noise, dead


def _select_reply(lines, current="no-reply"):
    """Scan drained lines for the firmware's `menu select` reply; return "ok", its
    error string (e.g. "stale seq, menu changed"), or `current` if not present.
    Format (src/core/serial_commands/phone_commands.cpp): okCmd ->
    {"ok":true,"cmd":"menu.select",...}, fail -> {"ok":false,"cmd":"menu.select",
    "error":"..."}."""
    for x in lines:
        if '"cmd":"menu.select"' not in x:
            continue
        try:
            j = json.loads(x[x.find("{"):])
        except Exception:
            continue
        if j.get("ok"):
            return "ok"
        return j.get("error") or "fail"
    return current


def capture_tool(board, parent_snap, label, expect, settle_s=CAPTURE_SETTLE_S, max_s=CAPTURE_MAX_S):
    """Turn the stream ON, THEN enter the tool, so the entry draw (fillScreen +
    title) is captured - starting the stream after the select misses the once-drawn
    title (opencode's live Sniffer false-negative).

    Polls for a title-bearing tool: keeps capturing (up to max_s) until the expected
    title appears, then stops early. This covers a tool with a slow setup phase -
    e.g. BLE scan/iBeacon tear WiFi down first and show a progress screen for several
    seconds before their own screen, which a fixed short window missed (opencode's
    BLE-Scan/iBeacon "WiFi" false-negative). A no-title tool captures settle_s.
    Returns (raw, noise, dead, found, capped, capture_s, diag). capped = the title
    poll hit max_s without the title appearing (a hang vs a token mismatch). diag =
    {"select","seq_src"}: the firmware's `menu select` reply ("ok" / its error, e.g.
    "stale seq, menu changed" / "no-reply") and whether the seq was "fresh" (re-fetched)
    or "fallback" (menu_get returned nothing -> parent_snap's possibly-stale seq). For a
    capped capture this disambiguates (Muse 02:46): select=ok -> accepted, so a still-
    capped is a teardown hang or a no-text/no-fillScreen tool (check final layout), not a
    nav miss; select=stale+fresh -> residual race (add a retry); select=stale+fallback ->
    the fallback fired and used a stale seq (fix the fallback, not add a retry)."""
    o = next((o for o in parent_snap.get("options", []) if o["label"] == label), None)
    if not o:
        return b"", [], False, False, False, 0.0, {"select": "n/a", "seq_src": "n/a"}
    board.send("screen stream on", 0.3)
    # Flush the parent-menu re-dump so the capture after the select starts at the
    # entry draw (anchors the window ~at the select keypress). Drain until quiet
    # (no frame for 0.3 s), capped at 2 s. Residual: if the parent streams past the
    # cap a sliver can leak; the entry fillScreen then drops it (scan_text).
    t0 = time.time()
    while time.time() - t0 < 2.0 and board.drain(0.3):
        pass
    # Re-fetch a FRESH seq right before selecting. The seq in parent_snap predates
    # the stream-on + flush above, and a clock-tick redraw bumps the menu seq, so
    # the firmware REJECTS a stale-seq `menu select` - the tool never opens and the
    # capture sits on the parent menu for the whole poll (observed on HW: BLE Scan /
    # iBeacon capped=True, final='... | WiFi'). menu_get also drains parent frames
    # before the select. Falls back to parent_snap's seq if menu_get returns nothing.
    fresh = board.menu_get()
    sel, seq, seq_src = o, parent_snap.get("seq"), "fallback"
    if fresh:
        sel = next((x for x in fresh.get("options", []) if x["label"] == label), o)
        seq = fresh.get("seq", seq)
        seq_src = "fresh"
    try:
        board.s.write(("menu select %d %d\n" % (sel["n"], seq)).encode())
        board.s.flush()
    except Exception as e:
        return (b"", ["SERIAL-DIED: %s" % e], True, True, False, round(time.time() - t0, 1),
                {"select": "write-failed", "seq_src": seq_src})
    wants = expect if isinstance(expect, (list, tuple)) else ([expect] if expect else [])
    raw, noise = bytearray(), []
    sel_resp = "no-reply"  # the firmware's `menu select` reply, scanned from the stream
    t0 = time.time()
    hit_title = False
    while time.time() - t0 < (max_s if wants else settle_s):
        chunk = board.drain(POLL_CHUNK_S)
        if sel_resp == "no-reply":
            sel_resp = _select_reply(chunk, sel_resp)
        r, n, dead = _parse_screen(chunk)
        raw += r
        noise += n
        diag = {"select": sel_resp, "seq_src": seq_src}
        if dead:
            return bytes(raw), noise[:8], True, True, False, round(time.time() - t0, 1), diag
        if wants:
            ever, _ = _scan_bytes(bytes(raw))
            if any(str(w).lower() in ever.lower() for w in wants):
                # Title appeared, but that proves entry, not survival: one more chunk
                # catches a tool that draws its title then crashes/bounces right after
                # (Muse 01:49 #1). A crash here still surfaces as SERIAL-DIED.
                hit_title = True
                chunk2 = board.drain(POLL_CHUNK_S)
                if sel_resp == "no-reply":
                    sel_resp = _select_reply(chunk2, sel_resp)
                r2, n2, dead2 = _parse_screen(chunk2)
                raw += r2
                noise += n2
                diag = {"select": sel_resp, "seq_src": seq_src}
                if dead2:
                    return bytes(raw), noise[:8], True, True, False, round(time.time() - t0, 1), diag
                break
    capped = bool(wants) and not hit_title  # hit the cap without the title (hang)
    board.send("screen stream off", 0.4)
    return (bytes(raw), noise[:8], False, True, capped, round(time.time() - t0, 1),
            {"select": sel_resp, "seq_src": seq_src})


def goto(board, path):
    """Home, then follow `path` (list of labels). Final menu snapshot or None."""
    board.send("menu home", 1.2)
    snap = board.menu_get()
    for label in path:
        if not snap or not board.select_label(snap, label, 1.5):
            return None
        snap = board.menu_get()
    return snap


def at_main(board):
    snap = board.menu_get()
    return bool(snap) and "main" in str(snap.get("title", "")).lower()


def unwind(board, entry):
    """Return to Main Menu. Record the failure class before rebooting if the
    tool did not exit on `menu home` (a wedge)."""
    board.send("menu home", 1.2)
    if at_main(board):
        return
    entry.setdefault("timeout_class", "no-exit")
    entry["unwind"] = "reboot"
    try:
        board.reboot()
    except Exception as e:
        entry["recovery"] = "reboot-failed: %s" % e


def act_assert(board, path, label, expect, report):
    full = "/".join(path + [label])
    entry = {"path": full, "action": "enter", "expect": expect}
    snap = goto(board, path)
    if not snap:
        entry.update({"pass": False, "timeout_class": "nav-fail"})
        report.append(entry)
        return
    entry["parent"] = str(snap.get("title") or (path[-1] if path else "(root)"))
    raw, noise, dead, found, capped, capture_s, diag = capture_tool(board, snap, label, expect)
    entry["capture_s"] = capture_s
    # The firmware's `menu select` reply + seq source (Muse 02:46): decisive for a
    # capped capture - select=ok means the tool was entered (so a still-capped is a
    # teardown hang or a no-text/no-fillScreen tool, not a nav miss), while a stale-seq
    # reply means the select was rejected (residual race if seq_src=fresh, a bad
    # fallback if seq_src=fallback). Recorded on every entry, printed on failures.
    entry["select"] = diag.get("select")
    entry["seq_src"] = diag.get("seq_src")
    if capped:
        # Title never appeared within the cap: a hang/slow setup, distinct from a
        # tool that drew a (wrong-token) screen fast (Muse 01:49 #2). The last-seen
        # text is in `detail` from assert_screen below.
        entry["capped"] = True
    if not found:
        entry.update({"pass": False, "timeout_class": "not-found"})
        report.append(entry)
        return
    os.makedirs(CAP_DIR, exist_ok=True)
    bin_path = os.path.join(CAP_DIR, "e2e_" + full.replace("/", "_") + ".bin")
    with open(bin_path, "wb") as f:
        f.write(raw)
    if dead:  # hard failure, not empty output to continue past
        entry.update({"pass": False, "timeout_class": "serial-dead",
                      "detail": "SERIAL-DIED during capture", "noise": noise[:6]})
        report.append(entry)
        raise BoardDied(full)
    tx = binscreen_json(bin_path)
    everdrawn, had_clear = scan_text(bin_path)
    ok, cls, detail = assert_screen(tx, expect, everdrawn, had_clear)
    # A PASS here means "title seen + survived one POLL_CHUNK_S settle chunk", NOT
    # "tool stayed entered": a graceful bounce back to the menu slower than that chunk
    # is a KNOWN GAP (Muse 01:57 #1) - it needs a parent-frame fingerprint, deferred
    # until opencode captures a real bounce rather than guessing its signature.
    entry.update({"pass": ok, "timeout_class": None if ok else cls, "detail": detail,
                  "keyframe": had_clear, "bin": os.path.relpath(bin_path, HERE), "bytes": len(raw)})
    if noise:
        entry["noise"] = noise[:6]
    unwind(board, entry)
    report.append(entry)


def policy_anomaly(label, snap, path):
    """(b)-lite collision guard (Muse 01:35 #3), wired to opencode's menu_policy
    path-sanity map: flag an ENTER/ASSERT label found under a parent whose known
    child set does not include it - the dangerous case where a scanned name equal
    to an allowlisted label (e.g. a BLE device advertising as "Detector") would
    otherwise be selected. Delegates to menu_policy.parent_allows(parent, label),
    which is permissive for UNKNOWN parents (so menus can evolve) and strict for
    KNOWN ones. Permissive when that function is absent. Parent identity = the
    menu's own title, falling back to the label we entered."""
    checker = getattr(menu_policy, "parent_allows", None)
    if not callable(checker):
        return None
    parent = str(snap.get("title") or (path[-1] if path else "root")).strip()
    if checker(parent, label):
        return None
    return "policy-anomaly: %r is not a known child of %r" % (label, parent)


def dfs(board, path, report, seen):
    if len(path) > MAX_DEPTH:
        return
    snap = goto(board, path)
    if not snap:
        report.append({"path": "/".join(path) or "(root)", "action": "nav-fail", "pass": False})
        return
    # Record the menu's own title as the parent of every child decided here, so the
    # summary can list parents actually seen vs the guard's known keys - a live title
    # that misses a map key (spacing/spelling) makes the guard silently permissive
    # there, and that must be visible (Muse 02:26 #2).
    ptitle = str(snap.get("title") or (path[-1] if path else "(root)"))
    for o in snap.get("options", []):
        label = o["label"]
        if menu_policy.is_navigation(label):
            continue
        full = "/".join(path + [label])
        if full in seen:
            continue
        seen.add(full)
        kind, info = menu_policy.decide(label)
        if kind in ("enter", "assert"):
            anomaly = policy_anomaly(label, snap, path)
            if anomaly:
                # Loud + fail-the-run, not silent: a collision must be visible on the
                # first run it happens, and is NEVER selected (we continue past it).
                report.append({"path": full, "action": "anomaly", "pass": False,
                               "reason": anomaly, "parent": ptitle})
                continue
        if kind == "enter":
            # Honour opencode's menu_policy.recurse(): do not descend menus whose
            # children are volatile (scanned AP lists, file browsers) - they would
            # pollute paths and risk matching a real AP/config action. The per-child
            # default-deny below is the fail-closed secondary: an unknown child label
            # is skipped, never recursed, even in an unmarked dynamic menu.
            if menu_policy.recurse(label):
                dfs(board, path + [label], report, seen)
            else:
                report.append({"path": full, "action": "skip", "pass": None,
                               "reason": "non-recursive (volatile menu)", "parent": ptitle})
        elif kind == "assert":
            act_assert(board, path, label, info, report)
        else:
            report.append({"path": full, "action": "skip", "pass": None,
                           "reason": info, "parent": ptitle})


def claim_lock():
    if os.path.exists(LOCK):
        with open(LOCK) as f:
            raise SystemExit("board lock held: %s (delete %s if stale)" % (f.read().strip(), LOCK))
    with open(LOCK, "w") as f:
        f.write("e2e_menu pid=%d t=%s" % (os.getpid(), time.strftime("%H:%M:%S")))


def release_lock():
    try:
        os.remove(LOCK)
    except OSError:
        pass


def run_live(port, out_path, build_hash=None):
    from serial_io import Board  # lazy: --replay needs no pyserial
    claim_lock()
    report, meta = [], {"port": port}
    if build_hash:
        # Operator-asserted flashed commit, NOT board-verified (the board's version
        # string is always "dev/Homebrew"). Named *_asserted so a reader never reads
        # it as measured (Muse 02:11).
        meta["build_hash_asserted"] = build_hash
    try:
        board = Board(port)
        board.reboot()
        info = board.sys_info() or {}
        meta["build"] = info.get("version") or info.get("fw") or "?"
        meta["boot_dmaLargest"] = info.get("dmaLargest")
        meta["capture"] = {"settle_s": CAPTURE_SETTLE_S, "max_s": CAPTURE_MAX_S,
                           "chunk_s": POLL_CHUNK_S}
        try:
            dfs(board, [], report, set())
        except BoardDied as e:
            meta["aborted"] = "serial-dead at %s" % e
        board.close()
    finally:
        release_lock()
    return summarize(report, out_path, **meta)


# =========================== replay (no board) =======================
def run_replay(cap_dir, out_path):
    """Assert over pre-captured .bin files; the expected title comes from
    menu_policy.ASSERT keyed by the file's last path component."""
    report = []
    bins = sorted(f for f in os.listdir(cap_dir) if f.endswith(".bin"))
    if not bins:
        raise SystemExit("no .bin files in %s" % cap_dir)
    for fn in bins:
        stem = fn[:-4].replace("e2e_", "")
        leaf = stem.split("_")[-1]
        expect = menu_policy.ASSERT.get(leaf, "")
        bin_path = os.path.join(cap_dir, fn)
        tx = binscreen_json(bin_path)
        everdrawn, had_clear = scan_text(bin_path)
        ok, cls, detail = assert_screen(tx, expect, everdrawn, had_clear)
        report.append({"path": stem.replace("_", "/"), "action": "replay", "expect": expect,
                       "pass": ok, "timeout_class": None if ok else cls, "detail": detail,
                       "keyframe": had_clear, "bin": fn, "lines": len(tx.get("lines", []))})
    return summarize(report, out_path, replay=cap_dir)


# ============================== report ===============================
def summarize(report, out_path, **meta):
    # A full denominator so runs are comparable and "walk passed" is never read as
    # "every tool entered" (Muse 01:35 #4): asserted vs denied vs not-entered
    # (NO_RECURSE) vs policy anomalies are counted apart.
    entered = [e for e in report if e["action"] in ("enter", "replay")]
    passed = [e for e in entered if e.get("pass")]
    skips = [e for e in report if e["action"] == "skip"]
    not_entered = [e for e in skips if "non-recursive" in str(e.get("reason") or "")]
    denied = [e for e in skips if e not in not_entered]
    anomalies = [e for e in report if e["action"] == "anomaly"]
    nav_fail = [e for e in report if e["action"] == "nav-fail"]
    capped = [e for e in report if e.get("capped")]
    # Loud guard state (Muse 01:49 #4): "0 anomalies" must never be mistaken for
    # "the collision guard was on". It is on only when menu_policy exposes the
    # parent_allows map (opencode's ALLOWED_PARENTS).
    amap = getattr(menu_policy, "ALLOWED_PARENTS", None)
    guard = ("on (%d parents)" % len(amap)) if callable(getattr(menu_policy, "parent_allows", None)) and amap \
        else "OFF (no parent_allows map)"
    # Parents actually seen vs the guard's known keys (Muse 02:26 #2): a live title
    # that misses a map key leaves the guard permissive there, silently. Listing both
    # makes that visible - one walk then proves every map key is a live title.
    parents_seen = sorted({e["parent"] for e in report if e.get("parent")})
    parents_unknown = sorted(p for p in parents_seen if amap is not None and p not in amap) if amap else []
    summary = {"entries": len(report), "asserted": len(entered),
               "passed": len(passed), "failed": len(entered) - len(passed),
               "denied": len(denied), "not_entered_norecurse": len(not_entered),
               "anomalies": len(anomalies), "nav_fail": len(nav_fail),
               # capped = hit CAPTURE_MAX_S without the title (teardown/hang pressure,
               # a trend to watch - not a blind reason to raise the cap). It is a
               # SUBSET of `failed`, not an additive bucket: a capped capture never
               # found the title, so assert_screen also fails it no-title - the
               # denominator does not double-count (Muse 01:57 #2 / 02:04 #2).
               "capped": len(capped), "anomaly_guard": guard,
               "parents_seen": parents_seen, "parents_unknown_to_guard": parents_unknown}
    ok = (len(passed) == len(entered)) and not anomalies and not nav_fail
    doc = {"meta": dict(meta, when=time.strftime("%Y-%m-%d %H:%M:%S")),
           "summary": summary, "entries": report}
    if out_path:
        with open(out_path, "w") as f:
            json.dump(doc, f, indent=1)
    print(json.dumps(summary, indent=1))
    for e in report:
        mark = {True: "PASS", False: "FAIL", None: "skip"}[e.get("pass")]
        extra = "" if e.get("pass") else "  <- %s" % (e.get("detail") or e.get("reason") or "")
        if e.get("select") is not None:
            # select reply + seq source on EVERY entered tool (pass and fail), so the
            # passing control (Ninebot/Sniffer) carries its tag too - otherwise
            # Ninebot-passes-while-BLE-caps stays timing-luck-vs-BLE-specific (Muse 02:54).
            extra += "  [select=%s seq=%s]" % (e.get("select"), e.get("seq_src"))
        print("  [%s] %-28s %s%s" % (mark, e["path"], e.get("timeout_class") or e.get("action") or "", extra))
    if anomalies:
        print("  !! %d POLICY ANOMALY (label under unexpected parent, never selected)" % len(anomalies))
    if parents_unknown:
        # Warn, don't fail - menus evolve; but the guard was permissive for these.
        print("  ~~ guard permissive for %d parent(s) not in the map: %s" % (
            len(parents_unknown), ", ".join(parents_unknown)))
    return 0 if ok else 1


def main():
    global MAX_DEPTH
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM8")
    ap.add_argument("--replay", metavar="DIR", help="assert over .bin files, no board")
    ap.add_argument("--out", default=None, help="write JSON report to this path")
    ap.add_argument("--max-depth", type=int, default=MAX_DEPTH)
    ap.add_argument("--build-hash", default=None,
                    help="operator-asserted flashed commit; recorded as build_hash_asserted (not board-verified)")
    a = ap.parse_args()
    MAX_DEPTH = a.max_depth
    if a.replay:
        return run_replay(a.replay, a.out)
    return run_live(a.port, a.out, a.build_hash)


if __name__ == "__main__":
    sys.exit(main())
