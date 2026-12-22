// Host stub for NimBLEScan.h. Scan start/stop are counted and start() can be
// made to fail so lifecycle tests can assert cleanup on error paths.
#pragma once
#include <cstdint>
#include "NimBLEAdvertisedDevice.h"

inline int g_scanStartCalls = 0;
inline int g_scanStopCalls = 0;
inline bool g_scanStartResult = true;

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
    bool start(uint32_t, bool, bool) {
        g_scanStartCalls++;
        return g_scanStartResult;
    }
    bool stop() {
        g_scanStopCalls++;
        return true;
    }
};
