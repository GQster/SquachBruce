#!/usr/bin/env bash
# Host unit tests: detector engine, radio memory gates, serial JSON helpers.
# No PlatformIO, no hardware. Compiles REAL sources against stub headers.
# See README.md for what is/isn't covered.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

CXX="${CXX:-g++}"
# -D_GNU_SOURCE: signatures.cpp uses strcasestr/strcasecmp (glibc).
# ASan+UBSan catch OOB reads in the payload/frame parsers; if your
# toolchain lacks them, rerun with SANITIZE= (empty).
SANITIZE="${SANITIZE--fsanitize=address,undefined -fno-sanitize-recover=all}"

echo "== detector engine =="
# shellcheck disable=SC2086
"$CXX" -std=c++17 -g -O1 -Wall -Wextra -D_GNU_SOURCE $SANITIZE \
    -I stubs -I "$ROOT/src/modules/detector" \
    test_detector.cpp \
    "$ROOT/src/modules/detector/signatures.cpp" \
    "$ROOT/src/modules/detector/remote_id.cpp" \
    -o "$TMP/test_detector"
"$TMP/test_detector"

echo "== radio memory gates =="
# shellcheck disable=SC2086
"$CXX" -std=c++17 -g -O1 -Wall -Wextra -DBRUCE_NO_SDR_JAMMER=1 $SANITIZE \
    -I stubs -I "$ROOT/src" \
    test_radio_mem.cpp -o "$TMP/test_radio_mem"
"$TMP/test_radio_mem"

echo "== menu titles =="
# shellcheck disable=SC2086
"$CXX" -std=c++17 -g -O1 -Wall -Wextra $SANITIZE \
    -I stubs -I "$ROOT/src/core" \
    test_menu_snapshot.cpp "$ROOT/src/core/menu_snapshot.cpp" "$ROOT/src/core/serial_json.cpp" \
    -o "$TMP/test_menu_snapshot"
"$TMP/test_menu_snapshot"

echo "== serial JSON helpers =="
# shellcheck disable=SC2086
"$CXX" -std=c++17 -g -O1 -Wall -Wextra $SANITIZE \
    -I stubs -I "$ROOT/src/core" \
    test_serial_json.cpp "$ROOT/src/core/serial_json.cpp" \
    -o "$TMP/test_serial_json"
"$TMP/test_serial_json"
