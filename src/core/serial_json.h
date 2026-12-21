// Shared helpers for the phone-page JSON serial API (detector/sys/menu/
// files/cfg). One JSON object per line on serialDevice; a mutex keeps
// unsolicited event lines (detector task, menu stream) from interleaving
// byte-wise with command replies (serial task). Other firmware Serial
// prints can still interleave -- the page filters non-JSON lines.
#pragma once

#include <Arduino.h>
#include <vector>

// Print one line under the shared serial mutex (created lazily).
void serialJsonPrintln(const String &line);

// JSON string escaping, including \u00XX for control / non-ASCII bytes so
// SSIDs/labels with invalid UTF-8 still produce parseable JSON.
String jsonEscapeStr(const String &s);
String jsonStr(const String &s); // quoted + escaped

// Base64 (standard alphabet, padded). Free-form args (paths, passwords,
// file chunks) travel base64-encoded: SimpleCLI quoting is fragile and
// paths/passwords may contain spaces.
String b64Encode(const uint8_t *data, size_t len);
String b64EncodeStr(const String &s);
// Strict-ish decode: rejects bad alphabet/padding and oversize output.
bool b64Decode(const String &in, std::vector<uint8_t> &out, size_t maxOut);
bool b64DecodeStr(const String &in, String &out, size_t maxOut = 512);

// Normalize a user path to an absolute path inside the FS root.
// Rejects ".." escapes, backslashes, NUL/control chars and overlong paths.
// "" and "/" normalize to "/". Returns false on rejection.
bool normalizeFsPath(const String &in, String &out);
