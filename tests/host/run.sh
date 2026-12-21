#!/usr/bin/env bash
# Host unit tests for the detector module. No PlatformIO, no hardware.
# Compiles the REAL signatures.cpp and #includes the REAL detector.cpp
# against stub headers in stubs/ (Arduino/NimBLE/esp_wifi/FreeRTOS/...).
# See README.md for what is/isn't covered.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
BIN="$(mktemp -d)/test_detector"
trap 'rm -rf "$(dirname "$BIN")"' EXIT

CXX="${CXX:-g++}"
# -D_GNU_SOURCE: signatures.cpp uses strcasestr/strcasecmp (glibc).
# ASan+UBSan catch OOB reads in the payload/frame parsers; if your
# toolchain lacks them, rerun with SANITIZE= (empty).
SANITIZE="${SANITIZE--fsanitize=address,undefined -fno-sanitize-recover=all}"

"$CXX" -std=c++17 -g -O1 -Wall -Wextra -D_GNU_SOURCE $SANITIZE \
    -I stubs \
    -I "$ROOT/src/modules/detector" \
    test_detector.cpp \
    "$ROOT/src/modules/detector/signatures.cpp" \
    "$ROOT/src/modules/detector/remote_id.cpp" \
    -o "$BIN"

"$BIN"
