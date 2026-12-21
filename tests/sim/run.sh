#!/usr/bin/env bash
# Run all detector simulation + WebUSB/Web Serial page tests. No hardware, no deps
# beyond python3 (stdlib) and node (built-in test runner).
set -euo pipefail
cd "$(dirname "$0")"

PY=python3
if ! command -v "$PY" >/dev/null 2>&1; then
  PY=python
  if ! command -v "$PY" >/dev/null 2>&1; then
    echo "ERROR: python3/python not found; simulator tests cannot run" >&2
    exit 1
  fi
fi

echo "== python: simulator + protocol conformance =="
"$PY" -m unittest test_simulator test_conformance -v

echo "== docs/ published copies match webui-usb/ canonical =="
for f in index.html commands.html flash.html esptool-js.bundle.js esptool-js.LICENSE firmware/manifest.json manifest.webmanifest sw.js; do
  if ! cmp -s "../../webui-usb/$f" "../../docs/$f"; then
    echo "ERROR: docs/$f differs from webui-usb/$f — re-copy before publishing" >&2
    exit 1
  fi
done

echo "== node: webui-usb page logic vs mock navigator.usb + navigator.serial =="
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node not found; page tests cannot run" >&2
  exit 1
fi
node --test page.test.mjs flash.test.mjs

echo "ALL TESTS PASSED"
