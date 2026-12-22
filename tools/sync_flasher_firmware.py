#!/usr/bin/env python3
"""Sync the browser-flasher firmware (webui-usb/firmware + docs/firmware).

Takes the merged ESP32-S3 image produced by a `pio run -e
esp32-s3-devkitc-1-psram` build and publishes it, identically, into both
flasher trees so https://gqster.github.io/SquachBruce/flash.html always
serves firmware that matches the source it was built from:

  * copies the merged bin in as `SquachBruce-esp32s3-<version>.bin`,
    deleting any other *.bin so each tree holds exactly one current image
    (repo size), and
  * writes both `firmware/manifest.json` (version / date / file / size /
    sha256), which flash.html reads (no-cache) and SHA-256-verifies
    before flashing.

The firmware bin and its manifest are never precached by sw.js and are
fetched fresh, so this step does NOT bump the `bruce-detector-v<N>` cache
(that is only for the precached page assets: index/flash/commands/
bundle/manifest.webmanifest).

Idempotent: re-running with the same build rewrites identical bytes, so
`git status` stays clean when nothing changed. Run from CI or locally:

    python tools/sync_flasher_firmware.py
    python tools/sync_flasher_firmware.py --bin path/to/image.bin --version abc1234

Mirrors the manual release steps in webui-usb/PUBLISH.md and is covered
by tests/sim/test_conformance.py::TestBrowserFlasher.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TREES = (ROOT / "webui-usb" / "firmware", ROOT / "docs" / "firmware")

# Candidate merged images, best first. firmware.factory.bin is the image
# verified booting on hardware; Bruce-<env>.bin is build.py's merge-bin
# output (a fallback if the platform did not emit the factory image).
DEFAULT_BINS = (
    ROOT / ".pio" / "build" / "esp32-s3-devkitc-1-psram" / "firmware.factory.bin",
    ROOT / "Bruce-esp32-s3-devkitc-1-psram.bin",
)

NOTES = ("Merged image (bootloader + partitions + firmware), flash at 0x0. "
         "ESP32-S3 N16R8 devkit, native USB port.")


def git_short_sha() -> str:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short=7", "HEAD"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        )
        return out.stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return "unknown"


def pick_bin(explicit: str | None) -> Path:
    if explicit:
        p = Path(explicit)
        if not p.is_absolute():
            p = ROOT / p
        if not p.is_file():
            sys.exit(f"error: --bin not found: {p}")
        return p
    for cand in DEFAULT_BINS:
        if cand.is_file():
            return cand
    sys.exit(
        "error: no merged firmware image found. Build it first:\n"
        "  pio run -e esp32-s3-devkitc-1-psram\n"
        f"Looked for: {', '.join(str(p) for p in DEFAULT_BINS)}"
    )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bin", help="merged image to publish (default: the "
                    "psram env's firmware.factory.bin, else Bruce-<env>.bin)")
    ap.add_argument("--version", help="manifest version / bin name tag "
                    "(default: git short SHA of HEAD)")
    ap.add_argument("--date", help="manifest date YYYY-MM-DD (default: today UTC)")
    args = ap.parse_args()

    src = pick_bin(args.bin)
    data = src.read_bytes()
    version = args.version or git_short_sha()
    date = args.date or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    file_name = f"SquachBruce-esp32s3-{version}.bin"
    sha256 = hashlib.sha256(data).hexdigest()

    manifest = {
        "address": 0,
        "chip": "ESP32-S3",
        "date": date,
        "file": file_name,
        "name": "SquachBruce",
        "notes": NOTES,
        "sha256": sha256,
        "size": len(data),
        "version": version,
    }
    # sort_keys + compact separators reproduce the existing single-line
    # format exactly, so unrelated manifests diff cleanly.
    manifest_text = json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n"

    print(f"source : {src.relative_to(ROOT)}")
    print(f"image  : {file_name}  ({len(data)} bytes)")
    print(f"sha256 : {sha256}")
    for tree in TREES:
        tree.mkdir(parents=True, exist_ok=True)
        for old in tree.glob("*.bin"):
            if old.name != file_name:
                old.unlink()
                print(f"  removed stale {old.relative_to(ROOT)}")
        (tree / file_name).write_bytes(data)
        (tree / "manifest.json").write_text(manifest_text, encoding="utf-8")
        print(f"  wrote {(tree / file_name).relative_to(ROOT)} + manifest.json")
    print("done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
