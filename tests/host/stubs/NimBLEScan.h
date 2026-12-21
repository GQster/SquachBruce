// Host stub for NimBLEScan.h.
#pragma once
#include "NimBLEAdvertisedDevice.h"

class NimBLEScanCallbacks {
public:
    virtual ~NimBLEScanCallbacks() = default;
    virtual void onDiscovered(const NimBLEAdvertisedDevice *) {}
    virtual void onResult(const NimBLEAdvertisedDevice *) {}
};

class NimBLEAdvertising {
public:
    bool isAdvertising() const { return false; }
    bool stop() { return true; }
};

class NimBLEScan {
public:
    void setScanCallbacks(NimBLEScanCallbacks *) {}
    void setActiveScan(bool) {}
    void setInterval(uint16_t) {}
    void setWindow(uint16_t) {}
    void setDuplicateFilter(bool) {}
    void setMaxResults(int) {}
    bool start(uint32_t, bool, bool) { return true; }
    bool stop() { return true; }
};
