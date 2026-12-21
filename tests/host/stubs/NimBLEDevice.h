// Host stub for NimBLEDevice.h.
#pragma once
#include "NimBLEScan.h"

class NimBLEDevice {
public:
    static void init(const char *) {}
    static NimBLEScan *getScan() {
        static NimBLEScan scan;
        return &scan;
    }
    static NimBLEAdvertising *getAdvertising() {
        static NimBLEAdvertising adv;
        return &adv;
    }
};
