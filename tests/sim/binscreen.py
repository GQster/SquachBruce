"""Replay a captured TFT binlog (.bin from capture_screen.py) into a compact
semantic screen transcript - text rows with positions/colors, bars, size.

Cheaper and more precise for agents than rendering an image: the transcript is
diffable text/JSON.

Usage:
  python binscreen.py captures/WiFi_Sniffer.bin [--json]
"""
import json
import sys

# Same opcode table as the page (webui-usb/app.js BINLOG_KEYS).
KEYS = {
    0: ["fg"], 1: ["x", "y", "w", "h", "fg"], 2: ["x", "y", "w", "h", "fg"],
    3: ["x", "y", "w", "h", "r", "fg"], 4: ["x", "y", "w", "h", "r", "fg"],
    5: ["x", "y", "r", "fg"], 6: ["x", "y", "r", "fg"],
    7: ["x", "y", "x2", "y2", "x3", "y3", "fg"],
    8: ["x", "y", "x2", "y2", "x3", "y3", "fg"],
    9: ["x", "y", "rx", "ry", "fg"], 10: ["x", "y", "rx", "ry", "fg"],
    11: ["x", "y", "x1", "y1", "fg"],
    12: ["x", "y", "r", "ir", "startAngle", "endAngle", "fg", "bg"],
    13: ["x", "y", "bx", "by", "wd", "fg", "bg"],
    14: ["x", "y", "size", "fg", "bg", "txt"], 15: ["x", "y", "size", "fg", "bg", "txt"],
    16: ["x", "y", "size", "fg", "bg", "txt"], 17: ["x", "y", "size", "fg", "bg", "txt"],
    18: ["x", "y", "center", "ms", "fs", "file"], 19: ["x", "y", "fg"],
    20: ["x", "y", "h", "fg"], 21: ["x", "y", "w", "fg"], 99: ["w", "h", "rotation"],
}
SIGNED = {"x", "y", "x1", "y1", "x2", "y2", "x3", "y3", "w", "h",
          "r", "rx", "ry", "ir", "bx", "by", "wd", "center", "ms"}


def css565(v):
    n = int(v) & 0xFFFF
    return "#%02x%02x%02x" % (
        round(((n >> 11) & 31) * 255 / 31),
        round(((n >> 5) & 63) * 255 / 63),
        round((n & 31) * 255 / 31))


def parse(data):
    ops, errors, off = [], 0, 0
    while off < len(data):
        if data[off] != 0xAA:
            nxt = data.find(0xAA, off + 1)
            errors += 1
            if nxt < 0:
                break
            off = nxt
            continue
        if off + 3 > len(data):
            errors += 1
            break
        size, fn = data[off + 1], data[off + 2]
        if size < 3 or off + size > len(data):
            errors += 1
            break
        keys = KEYS.get(fn)
        if not keys:
            errors += 1
            off += size
            continue
        pos, left, op, ok = off + 3, size - 3, {"fn": fn}, True
        for k in keys:
            if k in ("txt", "file"):
                op[k] = data[pos:pos + left].decode("utf-8", "replace")
                pos, left = pos + left, 0
            elif k in ("rotation", "fs"):
                if left < 1:
                    ok = False
                    break
                op[k] = data[pos]
                pos, left = pos + 1, left - 1
            else:
                if left < 2:
                    ok = False
                    break
                v = (data[pos] << 8) | data[pos + 1]
                pos, left = pos + 2, left - 2
                if k in SIGNED and v > 32767:
                    v -= 65536
                op[k] = v
        if ok:
            ops.append(op)
        else:
            errors += 1
        off += size
    return ops, errors


def transcript(ops):
    """Replay ops with screen semantics: fills erase covered text, later text at
    the same spot overwrites, fillScreen clears. Without that, a redrawn screen
    looks like overlapping garbage."""
    info = {}
    items = []  # live text items in draw order
    bars = []
    for o in ops:
        fn = o["fn"]
        if fn == 99:
            info = {"w": o.get("w"), "h": o.get("h"), "rotation": o.get("rotation")}
        elif fn == 0:  # fillScreen
            items = []
        elif fn in (1, 2):  # fillRect
            x, y, w, h = o.get("x", 0), o.get("y", 0), o.get("w", 0), o.get("h", 0)
            items = [it for it in items
                     if not (x <= it["x"] < x + w and y <= it["y"] < y + h)]
            if fn == 2 and h <= 16 and w >= 24:
                bars.append({"y": y, "w": w})
        elif 14 <= fn <= 17:
            txt = str(o.get("txt", "")).replace("\\n", " ").replace("\r", " ").replace("\n", " ").strip()
            if not txt:
                continue
            it = {"x": o.get("x", 0), "y": o.get("y", 0), "size": o.get("size", 1),
                  "fg": o.get("fg"), "bg": o.get("bg"), "txt": txt}
            items = [p for p in items if (p["x"], p["y"]) != (it["x"], it["y"])]
            items.append(it)
    rows = {}
    for it in items:
        rows.setdefault(it["y"], []).append(it)
    lines = []
    for y in sorted(rows):
        segs = sorted(rows[y], key=lambda s: s["x"])
        # drop exact repeats at the same spot (a redrawn frame)
        uniq = []
        for seg in segs:
            if uniq and (uniq[-1]["x"], uniq[-1]["txt"]) == (seg["x"], seg["txt"]):
                continue
            uniq.append(seg)
        lines.append({
            "y": y,
            "size": max(s["size"] for s in uniq),
            "text": "  ".join(s["txt"] for s in uniq),
            "segments": [{"x": s["x"], "fg": css565(s["fg"]) if s["fg"] is not None else None,
                          "txt": s["txt"]} for s in uniq],
        })
    # keep the last occurrence of duplicate rows (scrolling logs redraw)
    out = []
    for l in lines:
        if out and out[-1]["text"] == l["text"]:
            continue
        out.append(l)
    width = info.get("w") or max((b["w"] + 10 for b in bars), default=240)
    for b in bars:
        b["pct"] = min(100, round(b["w"] / max(1, width) * 100))
    return {"screen": info, "lines": out, "bars": bars}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    as_json = "--json" in sys.argv
    if not args:
        print(__doc__)
        return 1
    with open(args[0], "rb") as f:
        data = f.read()
    ops, errors = parse(data)
    tx = transcript(ops)
    tx["ops"] = len(ops)
    tx["errors"] = errors
    # Secondary feedback: geometric sanity of what was drawn. Approximate
    # TFT_eSPI font width (6 px per char at size 1).
    sw = tx["screen"].get("w") or 240
    sh = tx["screen"].get("h") or 135
    issues = []
    for l in tx["lines"]:
        segs = l["segments"]
        for i, sg in enumerate(segs):
            w = len(sg["txt"]) * 6 * l["size"]
            if sg["x"] < 0 or sg["x"] + w > sw:
                issues.append("clip-x y=%d x=%d w=%d sw=%d %r" % (l["y"], sg["x"], w, sw, sg["txt"][:30]))
            if l["y"] < 0 or l["y"] + 8 * l["size"] > sh:
                issues.append("clip-y y=%d sh=%d %r" % (l["y"], sh, sg["txt"][:30]))
            for other in segs[i + 1:]:
                ow = len(other["txt"]) * 6 * l["size"]
                if sg["x"] < other["x"] + ow and other["x"] < sg["x"] + w:
                    issues.append("overlap y=%d %r vs %r" % (l["y"], sg["txt"][:20], other["txt"][:20]))
    tx["issues"] = issues
    if as_json:
        print(json.dumps(tx, indent=1))
        return 0
    print("screen %sx%s rot=%s  ops=%d errors=%d" % (
        tx["screen"].get("w", "?"), tx["screen"].get("h", "?"),
        tx["screen"].get("rotation", "?"), tx["ops"], tx["errors"]))
    for l in tx["lines"]:
        colors = " ".join("%s@%d" % (s["fg"], s["x"]) for s in l["segments"][:3])
        print("  y=%-4d sz=%d  %-48s  [%s]" % (l["y"], l["size"], l["text"][:48], colors))
    for b in tx["bars"]:
        print("  bar y=%-4d %d%%" % (b["y"], b["pct"]))
    if tx["issues"]:
        print("  CHECK issues (%d):" % len(tx["issues"]))
        for i in tx["issues"][:12]:
            print("   ", i)
    else:
        print("  CHECK: no clipping/overlap detected")
    return 2 if ("--check" in sys.argv and tx["issues"]) else 0


if __name__ == "__main__":
    sys.exit(main())
