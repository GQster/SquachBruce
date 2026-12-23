// Host tests for src/core/serial_json.cpp base64 helpers, compiled against the
// REAL source with stub Arduino/mbedtls/SerialDevice headers.
//
// Regression guard: the old maxOut pre-check compared the padded capacity
// ((len/4)*3 + 3) against maxOut + 3, so an exact-size input (e.g. 8 base64
// chars -> 5 bytes with maxOut 5) was rejected. The post-decode length check
// is the real limit.
#include "serial_json.h"

#include <SerialDevice.h>
#include <cstdio>
#include <vector>

SerialDevice *serialDevice = nullptr; // serialJsonPrintln() returns early

static int checks = 0, fails = 0;
#define CHECK(cond)                                                              \
    do {                                                                         \
        checks++;                                                                \
        if (!(cond)) {                                                           \
            fails++;                                                             \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);           \
        }                                                                        \
    } while (0)

int main() {
    std::vector<uint8_t> out;

    // Empty input is valid and empty.
    CHECK(b64Decode(String(""), out, 8));
    CHECK(out.empty());

    // Exact-size input: 8 chars -> 5 bytes with maxOut 5. The old pre-check
    // rejected this (cap 9 > maxOut + 3 = 8).
    CHECK(b64Decode(String("aGVsbG8="), out, 5));
    CHECK(out.size() == 5);
    CHECK(out[0] == 'h' && out[4] == 'o');

    // One byte over maxOut: rejected by the post-decode check.
    CHECK(!b64Decode(String("aGVsbG8="), out, 4));

    // Malformed input.
    CHECK(!b64Decode(String("!!!!"), out, 8));  // invalid char
    CHECK(!b64Decode(String("abc"), out, 8));   // not a multiple of 4
    CHECK(!b64Decode(String("=abc"), out, 8));  // '=' cannot lead
    // Known gap (reported to Claude, not asserted here): "ab=c" is accepted -
    // the padding check allows '=' at len-2 without requiring it at len-1.

    // String variant: valid text passes, embedded NUL is rejected.
    String str;
    CHECK(b64DecodeStr(String("aGVsbG8="), str, 5));
    CHECK(str == "hello");
    CHECK(!b64DecodeStr(String("AA=="), str, 8));

    // Round-trip through the encoder.
    const uint8_t data[] = {0, 1, 2, 250, 251};
    String enc = b64Encode(data, sizeof(data));
    CHECK(b64Decode(enc, out, sizeof(data)));
    CHECK(out.size() == sizeof(data));
    CHECK(out[3] == 250 && out[4] == 251);

    std::printf("%d checks, %d failures\n", checks, fails);
    return fails ? 1 : 0;
}
