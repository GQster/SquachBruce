#include "serial_json.h"
#include "SerialDevice.h"
#include "freertos/semphr.h"
#include "mbedtls/base64.h"

extern SerialDevice *serialDevice;

static SemaphoreHandle_t serialMx = nullptr;

void serialJsonPrintln(const String &line) {
    if (!serialDevice) return;
    if (!serialMx) serialMx = xSemaphoreCreateRecursiveMutex();
    if (serialMx) xSemaphoreTakeRecursive(serialMx, portMAX_DELAY);
    serialDevice->println(line);
    if (serialMx) xSemaphoreGiveRecursive(serialMx);
}

String jsonEscapeStr(const String &s) {
    String out;
    out.reserve(s.length() + 8);
    for (size_t i = 0; i < s.length(); i++) {
        uint8_t c = (uint8_t)s[i];
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20 || c >= 0x7F) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else out += (char)c;
        }
    }
    return out;
}

String jsonStr(const String &s) { return "\"" + jsonEscapeStr(s) + "\""; }

String b64Encode(const uint8_t *data, size_t len) {
    if (len == 0) return "";
    size_t cap = 4 * ((len + 2) / 3) + 1;
    std::vector<uint8_t> buf(cap);
    size_t outLen = 0;
    if (mbedtls_base64_encode(buf.data(), cap, &outLen, data, len) != 0) return "";
    return String((const char *)buf.data(), outLen);
}

String b64EncodeStr(const String &s) {
    return b64Encode((const uint8_t *)s.c_str(), s.length());
}

bool b64Decode(const String &in, std::vector<uint8_t> &out, size_t maxOut) {
    out.clear();
    if (in.length() == 0) return true;
    if (in.length() % 4 != 0) return false;
    for (size_t i = 0; i < in.length(); i++) {
        char c = in[i];
        bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                  (c >= '0' && c <= '9') || c == '+' || c == '/' || c == '=';
        if (!ok) return false;
        if (c == '=' && i < in.length() - 2) return false;
    }
    // Padding must be well-formed: '=' is confined to the final two positions (loop above),
    // and if the second-to-last char is '=' then the last must be '=' too. Without this,
    // "ab=c" slips through (mbedtls_base64_decode accepts it). "a===", "====" and len%4==1
    // are already rejected above (an '=' before len-2, or length not a multiple of 4).
    if (in.length() >= 2 && in[in.length() - 2] == '=' && in[in.length() - 1] != '=')
        return false;
    // No pre-check against maxOut: cap includes the base64 padding slop
    // (+3), so an exact-size input (e.g. 44 chars for maxOut 32) would be
    // rejected even though the decoded length fits. The outLen check below
    // is the real limit.
    size_t cap = (in.length() / 4) * 3 + 3;
    out.resize(cap);
    size_t outLen = 0;
    if (mbedtls_base64_decode(out.data(), cap, &outLen,
                              (const uint8_t *)in.c_str(), in.length()) != 0) {
        out.clear();
        return false;
    }
    if (outLen > maxOut) {
        out.clear();
        return false;
    }
    out.resize(outLen);
    return true;
}

bool b64DecodeStr(const String &in, String &out, size_t maxOut) {
    std::vector<uint8_t> bytes;
    if (!b64Decode(in, bytes, maxOut)) return false;
    for (uint8_t b : bytes) if (b == 0) return false;
    out = String((const char *)bytes.data(), bytes.size());
    return true;
}

bool normalizeFsPath(const String &in, String &out) {
    if (in.length() > 240) return false;
    for (size_t i = 0; i < in.length(); i++) {
        uint8_t c = (uint8_t)in[i];
        if (c < 0x20 || c == 0x7F || c == '\\') return false;
    }
    std::vector<String> parts;
    int start = 0;
    while (start <= (int)in.length()) {
        int slash = in.indexOf('/', start);
        String part = slash < 0 ? in.substring(start) : in.substring(start, slash);
        if (part == "..") {
            if (parts.empty()) return false; // would escape the FS root
            parts.pop_back();
        } else if (part.length() && part != ".") {
            if (part.length() > 64) return false;
            parts.push_back(part);
        }
        if (slash < 0) break;
        start = slash + 1;
    }
    out = "/";
    for (size_t i = 0; i < parts.size(); i++) {
        if (i) out += "/";
        out += parts[i];
    }
    return true;
}
