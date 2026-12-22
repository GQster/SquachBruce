// Host shim for <strings.h>. MinGW-w64 provides strcasecmp/strncasecmp but
// not strcasestr(), which signatures.cpp uses (glibc has it on Linux).
#pragma once
#include_next <strings.h>
#include <cctype>
#include <cstring>

#if !defined(__GLIBC__)
inline char *strcasestr(const char *haystack, const char *needle) {
    if (!*needle) return const_cast<char *>(haystack);
    for (; *haystack; ++haystack) {
        const char *h = haystack;
        const char *n = needle;
        while (*h && *n && std::tolower((unsigned char)*h) == std::tolower((unsigned char)*n)) {
            ++h;
            ++n;
        }
        if (!*n) return const_cast<char *>(haystack);
    }
    return nullptr;
}
#endif
