// Host stub for core/radio_mem.h — memory gates always pass on the host.
#pragma once
#include <cstddef>

constexpr size_t RADIO_BLE_MIN_DMA_BLOCK = 28 * 1024;
constexpr size_t RADIO_COEXIST_MIN_DMA_BLOCK = 48 * 1024;
inline bool g_coexistFits = true; // false: only one radio fits at a time
static inline size_t radioLargestDmaBlock() { return 64 * 1024; }
static inline bool radioHasMemForWifi() { return true; }
static inline bool radioHasMemForBle() { return true; }
static inline bool radioHasMemForCoexist() { return g_coexistFits; }
static inline const char *radioCanRun() { return g_coexistFits ? "both" : "either"; }
static inline const char *radioBleLowMemMsg() { return "Low RAM"; }
static inline bool radioBleControllerUp() { return false; }
static inline bool radioWifiDriverUp() { return false; }
static inline void radioForceWifiDown() {}
// Same rule as the real header, which test_radio_mem.cpp checks.
inline const char *radioReasonFor(size_t dma, bool running, bool wifiUp, bool bleUp) {
    if (running && !(wifiUp && bleUp)) return "degraded";
    return wifiUp && bleUp && dma < 8 * 1024 ? "low_memory" : "ok";
}
