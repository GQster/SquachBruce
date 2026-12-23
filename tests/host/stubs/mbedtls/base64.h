// Host stub for mbedtls/base64.h - a small, correct standard-alphabet
// implementation so serial_json.cpp's encode/decode paths are really tested.
#pragma once
#include <cstddef>
#include <cstdint>

// mbedtls error codes (negative)
constexpr int MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL = -0x002A;
constexpr int MBEDTLS_ERR_BASE64_INVALID_CHARACTER = -0x002C;

inline int _mb64val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

inline int mbedtls_base64_decode(unsigned char *dst, size_t dlen, size_t *olen,
                                 const unsigned char *src, size_t slen) {
    if (slen == 0) { if (olen) *olen = 0; return 0; }
    if (slen % 4 != 0) return MBEDTLS_ERR_BASE64_INVALID_CHARACTER;
    size_t out = (slen / 4) * 3;
    if (src[slen - 1] == '=') out--;
    if (slen > 1 && src[slen - 2] == '=') out--;
    if (dst == nullptr) { if (olen) *olen = out; return 0; }
    if (out > dlen) return MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL;
    size_t o = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (size_t i = 0; i < slen; i++) {
        char c = (char)src[i];
        if (c == '=') break;
        int v = _mb64val(c);
        if (v < 0) return MBEDTLS_ERR_BASE64_INVALID_CHARACTER;
        acc = (acc << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            dst[o++] = (unsigned char)((acc >> bits) & 0xFF);
        }
    }
    if (olen) *olen = o;
    return 0;
}

inline int mbedtls_base64_encode(unsigned char *dst, size_t dlen, size_t *olen,
                                 const unsigned char *src, size_t slen) {
    static const char T[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t need = 4 * ((slen + 2) / 3);
    if (dst == nullptr) { if (olen) *olen = need; return 0; }
    if (dlen < need) return MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL;
    size_t o = 0;
    for (size_t i = 0; i < slen; i += 3) {
        uint32_t n = (uint32_t)src[i] << 16;
        if (i + 1 < slen) n |= (uint32_t)src[i + 1] << 8;
        if (i + 2 < slen) n |= (uint32_t)src[i + 2];
        dst[o++] = (unsigned char)T[(n >> 18) & 63];
        dst[o++] = (unsigned char)T[(n >> 12) & 63];
        dst[o++] = (i + 1 < slen) ? (unsigned char)T[(n >> 6) & 63] : '=';
        dst[o++] = (i + 2 < slen) ? (unsigned char)T[n & 63] : '=';
    }
    if (olen) *olen = o;
    return 0;
}
