// Host stub for NimBLEDevice.h. init() can be made to fail and both calls are
// counted so lifecycle tests can assert bring-up/teardown.
#pragma once
#include "NimBLEScan.h"

inline int g_bleInitCalls = 0;
inline int g_bleDeinitCalls = 0;
inline bool g_bleInitResult = true;

class NimBLEDevice {
public:
    static bool init(const char *) {
        g_bleInitCalls++;
        return g_bleInitResult;
    }
    static bool deinit(bool clearAll = false) {
        (void)clearAll;
        g_bleDeinitCalls++;
        return true;
    }
    static NimBLEScan *getScan() {
        static NimBLEScan scan;
        return &scan;
    }
    static NimBLEAdvertising *getAdvertising() {
        static NimBLEAdvertising adv;
        return &adv;
    }
};
