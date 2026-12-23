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

static inline bool radioHasMemForBle() {
    // return true; // uncomment to disable it
    // Controller already enabled: the host bring-up is a no-op and needs no
    // new DMA. Without this, a BLE tool that leaves the stack up (the engine
    // panels do) makes every following BLE tool fail with "Low RAM".
    if (esp_bt_controller_get_status() == ESP_BT_CONTROLLER_STATUS_ENABLED) return true;
    if (radioLargestDmaBlock() >= RADIO_BLE_MIN_DMA_BLOCK) return true;

    // Not enough DMA memory - first hand the SDR bank back to the heap
    sdrBankHeapInit();
    sdrBankReleaseForRadio();
    if (radioLargestDmaBlock() >= RADIO_BLE_MIN_DMA_BLOCK) {
        return true;
    }

    // Still not enough - try to free WiFi
    Serial.println("[RAM] Low contiguous DMA memory for BLE, attempting to free WiFi...");

    // Disconnect WiFi if active
    if (WiFi.getMode() != WIFI_MODE_NULL || wifiConnected) {
        wifiDisconnect();
        delay(200);
        #ifdef WIFI_DEINIT_ON_DISCONNECT
        WiFi.mode(WIFI_OFF);
        #endif
        delay(300);
    }

    // Recheck after freeing WiFi
    if (radioLargestDmaBlock() >= RADIO_BLE_MIN_DMA_BLOCK) {
        Serial.printf("[RAM] WiFi freed, DMA block: %d bytes\n", radioLargestDmaBlock());
        return true;
    }

    // Still not enough - return false, caller shows error
    Serial.printf("[RAM] Still only %d bytes DMA block, minimum %d needed\n",
                  radioLargestDmaBlock(), RADIO_BLE_MIN_DMA_BLOCK);
    return false;
}

// Human-facing reason the BLE gate refused, tuned to the cause. After radio
// churn the DMA pool fragments: lots of total free DMA but no large contiguous
// block, so there is nothing to "free" and only a reboot defragments it. Real
// memory pressure (little total free DMA) still wants WiFi/SD freed. Measured
// fragmentation case on ESP32-S3: dmaFree ~96 KiB with dmaLargest ~22 KiB.
static inline const char *radioBleLowMemMsg() {
    if (heap_caps_get_free_size(MALLOC_CAP_DMA) >= 64 * 1024 &&
        radioLargestDmaBlock() < RADIO_BLE_MIN_DMA_BLOCK)
        return "Low RAM: reboot to free memory";
    return "Low RAM: free WiFi/SD first";
}

#endif // __RADIO_MEM_H__
