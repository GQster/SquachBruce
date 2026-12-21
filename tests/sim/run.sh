#!/usr/bin/env bash
# Run all detector simulation + WebUSB page tests. No hardware, no deps
# beyond python3 (stdlib) and node (built-in test runner).
set -euo pipefail
cd "$(dirname "$0")"

echo "== python: simulator + protocol conformance =="
python3 -m unittest test_simulator test_conformance -v

echo "== node: webui-usb page logic vs mock navigator.usb =="
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node not found; page tests cannot run" >&2
  exit 1
fi
node --test page.test.mjs

echo "ALL TESTS PASSED"
