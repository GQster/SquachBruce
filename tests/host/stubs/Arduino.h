// Host stub for Arduino.h — ONLY what detector.{h,cpp} use.
// millis() is a controllable fake clock: tests set g_fakeMillis.
#pragma once
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

#define IRAM_ATTR

inline uint32_t g_fakeMillis = 0;
inline uint32_t millis() { return g_fakeMillis; }

// BSD strlcpy: glibc >= 2.38 provides it; define it only where absent.
// Semantics match the ESP32 one either way.
#if !(defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 38)))
inline size_t strlcpy(char *dst, const char *src, size_t size) {
    size_t n = std::strlen(src);
    if (size) {
        size_t c = n < size - 1 ? n : size - 1;
        std::memcpy(dst, src, c);
        dst[c] = '\0';
    }
    return n;
}
#endif

// Minimal Arduino String: construction from C string / char / integers,
// concatenation, +=, c_str(). Enough for detector.cpp's JSON helpers.
class String {
public:
    String() = default;
    String(const char *s) : _s(s ? s : "") {}
    String(char c) : _s(1, c) {}
    String(int v) : _s(std::to_string(v)) {}
    String(unsigned v) : _s(std::to_string(v)) {}
    String(long v) : _s(std::to_string(v)) {}
    String(unsigned long v) : _s(std::to_string(v)) {}
    const char *c_str() const { return _s.c_str(); }
    size_t length() const { return _s.size(); }
    String &operator+=(const String &o) { _s += o._s; return *this; }
    String &operator+=(const char *o) { _s += o; return *this; }
    String &operator+=(char c) { _s += c; return *this; }
    bool operator==(const String &o) const { return _s == o._s; }
    bool operator==(const char *o) const { return _s == o; }
    friend String operator+(String a, const String &b) { a += b; return a; }
    friend String operator+(String a, const char *b) { a += b; return a; }
    friend String operator+(const char *a, const String &b) { String r(a); r += b; return r; }

private:
    std::string _s;
};

struct SerialStub {
    int printf(const char *, ...) { return 0; }
    void println(const char *) {}
    void println(const String &) {}
};
inline SerialStub Serial;
