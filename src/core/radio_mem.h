#ifndef __RADIO_MEM_H__
#define __RADIO_MEM_H__
/*
    Internal-DRAM contiguous-block guard for radio bring-up on no-PSRAM boards.

    On boards without PSRAM (e.g. m5stack-cardputer) the Wi-Fi and BLE stacks —
    plus the SD/SPI DMA buffers — all compete for the SAME internal DRAM. What
    actually gates them is not total free heap but the LARGEST CONTIGUOUS
    DMA-capable block. When that block is exhausted, esp_wifi_init /
    esp_bt_controller_init fail deep inside the SDK and leave the driver in a
    half-initialized state, which then crashes (LoadProhibited / abort()) on the
    next operation.

    These helpers let callers refuse to start a radio *before* touching it when
    there isn't enough contiguous DMA memory, turning an unavoidable crash into a
    clean, user-visible error.
*/
#include <esp_bt.h>
#include <esp_heap_caps.h>
#include <esp_wifi.h>
#include <stddef.h>
#include "core/wifi/wifi_common.h"
#include <WiFi.h>

// Largest contiguous DMA-capable internal block, in bytes. This is the number
// that gates Wi-Fi/BLE controller init.
static inline size_t radioLargestDmaBlock() { return heap_caps_get_largest_free_block(MALLOC_CAP_DMA); }

// Minimum contiguous DMA block required BEFORE bringing Wi-Fi up (checked at the
// scan/menu entry, i.e. before esp_wifi is touched at all).
constexpr size_t RADIO_WIFI_MIN_DMA_BLOCK = 15 * 1024;

// Minimum contiguous DMA block required before bringing the BLE stack up.
// Measured on Cardputer ADV: with the SDR bank reserved the menu heap only has
// ~15.8 kB contiguous and the controller still fails ("Malloc failed"), so the
// threshold must sit comfortably above that; the SDR bank hand-off below gives
// the heap ~64 kB more when the check fails.
#ifdef ESP32S3DEVKITC1
// ESP32-S3-DevKitC-1 (N16R8, SquachBruce): the 48 KiB figure above is Cardputer-ADV
// tuning and over-refuses here. On this board any first radio use (WiFi *or* BLE) takes
// a one-time ~27 KiB DMA-pool fragmentation split that esp_wifi_deinit cannot undo
// (HW-measured: fresh dmaLargest 59,380 -> 31,732 after a WiFite cycle, stable across
// cycles; BLE-only and detector-only land at 53,236). esp_bt was HW-verified to init and
// actively scan (34 devices w/ RSSI) at dmaLargest=31,732 with no failure, so 48 KiB was
// blocking WiFite->BLE / detector->BLE tool switches for no real reason. 28 KiB admits the
// stable 31,732 gate point with ~3 KiB headroom for boot variance, and sits well above any
// observed esp_bt floor. Board-gated so Cardputer and every other board keep 48 KiB.
constexpr size_t RADIO_BLE_MIN_DMA_BLOCK = 28 * 1024;
#else
constexpr size_t RADIO_BLE_MIN_DMA_BLOCK = 48 * 1024;
#endif

// SDR bank hand-off (implemented in modules/wifi/sdr.cpp): the SDR engine's
// 64 KiB SRAM bank is kept out of the heap behind a fence allocation so the IQ
// record/jammer can always start; when a radio bring-up finds the heap too
// small, releasing the fence returns the bank to the heap. After that the SDR
// needs a reboot (it refuses cleanly instead of corrupting the heap).
#if !defined(LITE_VERSION) && !defined(BRUCE_NO_SDR_JAMMER)
void sdrBankReleaseForRadio();
void sdrBankHeapInit();
#else
static inline void sdrBankReleaseForRadio() {}
static inline void sdrBankHeapInit() {}
#endif

static inline bool radioHasMemForWifi() {
    // Already-initialized driver: its buffers exist and starting promiscuous/
    // scan needs no new DMA, so the contiguous-block gate does not apply.
    // (Gating anyway refused usable tools after another tool left WiFi up.)
    wifi_mode_t mode;
    if (esp_wifi_get_mode(&mode) == ESP_OK) return true;
    if (radioLargestDmaBlock() >= RADIO_WIFI_MIN_DMA_BLOCK) return true;
    // Heap looks tight: hand the SDR bank back to the heap before Wi-Fi init
    sdrBankHeapInit();
    sdrBankReleaseForRadio();
    return radioLargestDmaBlock() >= RADIO_WIFI_MIN_DMA_BLOCK;
}

// --- Radio ownership / teardown helpers (two-regime coexistence gate) ---

// WiFi driver initialized? True even when the Arduino mode is NULL but the raw
// driver is up (e.g. the detector's esp_wifi_init path), so this - not the mode
// value - is the coexistence predicate.
static inline bool radioWifiDriverUp() {
    wifi_mode_t m;
    return esp_wifi_get_mode(&m) == ESP_OK;
}

// BLE controller enabled?
static inline bool radioBleControllerUp() {
    return esp_bt_controller_get_status() == ESP_BT_CONTROLLER_STATUS_ENABLED;
}

// Fully tear WiFi down, whoever owns it. Arduino layer first (clears WiFiClass
// connected/event/config state), then a raw deinit if the driver is still up -
// which covers the detector's raw esp_wifi_init and the inited-but-mode-NULL
// corner that wifiDisconnect() alone would skip. esp_wifi_stop() may return
// ESP_ERR_WIFI_NOT_STARTED in that corner; that is not a failure, so the
// esp_wifi_get_mode() recheck is the sole verdict. Menu BLE tools call this
// before init so the two stacks never coexist at low contiguous DMA.
static inline void radioForceWifiDown() {
    if (!radioWifiDriverUp()) return;
    if (WiFi.getMode() != WIFI_MODE_NULL || wifiConnected) {
        wifiDisconnect(); // disconnect + WiFi.mode(OFF) => esp_wifi_stop + deinit
        delay(200);
    }
    if (radioWifiDriverUp()) { // raw/detector-owned or mode-NULL: still initialized
        esp_wifi_stop();       // ESP_ERR_WIFI_NOT_STARTED here is fine - ignore
        esp_wifi_deinit();
        delay(100);
    }
}

static inline bool radioHasMemForBle() {
    // Controller already enabled: host bring-up is a no-op, needs no new DMA.
    // (A BLE tool that leaves the stack up must not make the next one refuse.)
    if (radioBleControllerUp()) return true;

    // Regime A (menu BLE tool): never init BLE while the WiFi driver is live - at
    // a mid contiguous-DMA level (e.g. 31,732 bytes with WiFi up) the two stacks
    // coexisting reset the chip. Tear WiFi fully down FIRST, BEFORE the memory
    // gate, so that block can no longer slip past into a crash. Every caller here
    // is a menu BLE tool; the detector runs both radios on purpose and uses
    // radioHasMemForCoexist() instead, never reaching this function.
    radioForceWifiDown();
    // Teardown did not take: refuse. Going on would init BLE next to a live WiFi
    // driver, which is the crash this gate exists to prevent.
    if (radioWifiDriverUp()) return false;
    if (radioLargestDmaBlock() >= RADIO_BLE_MIN_DMA_BLOCK) return true;

    // Tight heap: hand the SDR bank back to the heap and retry.
    sdrBankHeapInit();
    sdrBankReleaseForRadio();
    return radioLargestDmaBlock() >= RADIO_BLE_MIN_DMA_BLOCK;
}

// Block needed, with both radios off, to then run WiFi and BLE together (regime B:
// Signal panel, detector). Below it they run one radio and let the user pick.
// These are starting requirements, not what is left once both are up.
// HW-measured on ESP32-S3 N16R8. From 53,236 both run with room to spare. From
// 31,732 (after Sniffer) they still come up, but Signal is left with ~300 bytes of
// heap and finds nothing, and the detector's largest block sinks to 1.3 KB in 40 s.
constexpr size_t RADIO_COEXIST_MIN_DMA_BLOCK = 48 * 1024;

static inline bool radioHasMemForCoexist() {
    if (radioLargestDmaBlock() >= RADIO_COEXIST_MIN_DMA_BLOCK) return true;
    sdrBankHeapInit();
    sdrBankReleaseForRadio();
    return radioLargestDmaBlock() >= RADIO_COEXIST_MIN_DMA_BLOCK;
}

// What the board could run right now, for status reporting. Strictly read-only:
// it is polled (`detector status`, `sys info`), so unlike the gates above it must
// never hand the SDR bank over or tear a radio down.
//   "both"          WiFi and BLE together
//   "either"        one at a time, whichever the user picks
//   "wifi" / "ble"  only that one
//   "neither"
// A radio that is already up counts as running: its memory is spent, so the free
// block only says whether the OTHER one still fits on top. BLE on top of live WiFi
// needs the coexistence block; WiFi on top of live BLE is the detector's own
// bring-up order and needs just the WiFi block.
static inline const char *radioCanRunFor(size_t dma, bool wifiUp, bool bleUp) {
    if (wifiUp && bleUp) return "both";
    if (wifiUp) return dma >= RADIO_COEXIST_MIN_DMA_BLOCK ? "both" : "wifi";
    if (bleUp) return dma >= RADIO_WIFI_MIN_DMA_BLOCK ? "both" : "ble";
    if (dma >= RADIO_COEXIST_MIN_DMA_BLOCK) return "both";
    const bool wifiFits = dma >= RADIO_WIFI_MIN_DMA_BLOCK;
    const bool bleFits = dma >= RADIO_BLE_MIN_DMA_BLOCK;
    if (wifiFits && bleFits) return "either";
    return wifiFits ? "wifi" : bleFits ? "ble" : "neither";
}
static inline const char *radioCanRun() {
    return radioCanRunFor(radioLargestDmaBlock(), radioWifiDriverUp(), radioBleControllerUp());
}

// How the radios are doing, for status reporting:
//   "degraded"    running, but not both
//   "low_memory"  both running with little left: results stop coming in
//   "ok"
// HW-measured with both up: healthy 9-25 KiB, starved 1-6 KiB.
constexpr size_t RADIO_LOW_DMA_BLOCK = 8 * 1024;
static inline const char *radioReasonFor(size_t dma, bool running, bool wifiUp, bool bleUp) {
    if (running && !(wifiUp && bleUp)) return "degraded";
    return wifiUp && bleUp && dma < RADIO_LOW_DMA_BLOCK ? "low_memory" : "ok";
}

// Human-facing reason the BLE gate refused, tuned to the cause. After radio
// churn the DMA pool fragments: lots of total free DMA but no large contiguous
// block, so there is nothing to "free" and only a reboot defragments it. Real
// memory pressure (little total free DMA) still wants WiFi/SD freed. Measured
// fragmentation case on ESP32-S3: dmaFree ~96 KiB with dmaLargest ~22 KiB.
static inline const char *radioBleLowMemMsg() {
    // The gate always tears WiFi down first, so WiFi still up here means that failed.
    if (radioWifiDriverUp()) return "WiFi stuck on: reboot to use BLE";
    if (heap_caps_get_free_size(MALLOC_CAP_DMA) >= 64 * 1024 &&
        radioLargestDmaBlock() < RADIO_BLE_MIN_DMA_BLOCK)
        return "Low RAM: reboot to free memory";
    return "Low RAM: free WiFi/SD first";
}

#endif // __RADIO_MEM_H__
