// Host tests for src/core/radio_mem.h (the DMA gates), compiled against the
// REAL header with stub esp_wifi/esp_bt/heap headers.
//
// Regression guard for the RC-MEM fix: a radio whose driver is already
// initialized must pass the gate even when the largest contiguous DMA block is
// small - bring-up is a no-op then and gating it made working tools fail with
// "Low RAM". A genuinely uninitialized radio still needs the block.
// By path: stubs/core/radio_mem.h shadows it for the detector test, but this
// test must compile the REAL header.
#include "../../src/core/radio_mem.h"

#include <cstdio>
#include <cstring>
#include <string>

static int checks = 0, fails = 0;
#define CHECK(cond)                                                              \
    do {                                                                         \
        checks++;                                                                \
        if (!(cond)) {                                                           \
            fails++;                                                             \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);           \
        }                                                                        \
    } while (0)

int main() {
    // Low DMA, radio down: both gates refuse.
    g_largestDmaBlock = 4096;
    g_wifiGetModeResult = -1; // ESP_ERR_WIFI_NOT_INIT
    g_btStatus = ESP_BT_CONTROLLER_STATUS_IDLE;
    CHECK(!radioHasMemForWifi());
    CHECK(!radioHasMemForBle());

    // WiFi driver already initialized: gate passes despite low DMA.
    g_wifiGetModeResult = 0; // ESP_OK
    g_wifiMode = WIFI_MODE_STA;
    CHECK(radioHasMemForWifi());
    CHECK(!radioHasMemForBle()); // BLE still down

    // BLE controller already enabled: gate passes despite low DMA.
    g_btStatus = ESP_BT_CONTROLLER_STATUS_ENABLED;
    CHECK(radioHasMemForBle());

    // Plenty of DMA, radio down: both pass.
    g_largestDmaBlock = 64 * 1024;
    g_wifiGetModeResult = -1;
    g_wifiMode = WIFI_MODE_NULL;
    g_btStatus = ESP_BT_CONTROLLER_STATUS_IDLE;
    CHECK(radioHasMemForWifi());
    CHECK(radioHasMemForBle());

    // Regime-A coexistence fix: a menu BLE entry with the WiFi driver still up
    // must tear WiFi fully down BEFORE the memory gate, even at the mid DMA block
    // (~31,732 bytes) where WiFi-up + BLE-init resets real hardware. Guards that
    // the early DMA return can no longer skip the teardown.
    g_largestDmaBlock = 31732;
    g_wifiGetModeResult = 0; // WiFi driver up
    g_wifiMode = WIFI_MODE_STA;
    g_btStatus = ESP_BT_CONTROLLER_STATUS_IDLE;
    int stopsBefore = g_wifiStopCalls, deinitsBefore = g_wifiDeinitCalls;
    // WiFi went down, so only this board's BLE-alone threshold decides (devkit 28 KiB
    // admits 31,732; the 48 KiB default refuses it).
    CHECK(radioHasMemForBle() == (g_largestDmaBlock >= RADIO_BLE_MIN_DMA_BLOCK));
    CHECK(g_wifiStopCalls > stopsBefore && g_wifiDeinitCalls > deinitsBefore);
    CHECK(!radioWifiDriverUp());

    // Teardown that does not take: refuse even with plenty of DMA, and say why.
    g_largestDmaBlock = 64 * 1024;
    g_wifiGetModeResult = 0;
    g_wifiDeinitResult = -1;
    CHECK(!radioHasMemForBle());
    CHECK(std::strstr(radioBleLowMemMsg(), "WiFi stuck") != nullptr);
    g_wifiDeinitResult = 0;

    // Detector (regime B) coexistence preflight is check-only: no WiFi teardown,
    // refuses below the coexistence block and passes at the fresh-boot level.
    g_wifiGetModeResult = -1;
    g_wifiMode = WIFI_MODE_NULL;
    int stops2 = g_wifiStopCalls;
    g_largestDmaBlock = 31732;
    CHECK(!radioHasMemForCoexist());
    g_largestDmaBlock = 64 * 1024;
    CHECK(radioHasMemForCoexist());
    CHECK(g_wifiStopCalls == stops2); // check-only: never tore WiFi down

    // Status capacity. Thresholds are per board, so step off the constants.
    auto canRun = [](size_t dma, bool wifiUp, bool bleUp) {
        return std::string(radioCanRunFor(dma, wifiUp, bleUp));
    };
    const size_t kWifi = RADIO_WIFI_MIN_DMA_BLOCK, kBle = RADIO_BLE_MIN_DMA_BLOCK,
                 kBoth = RADIO_COEXIST_MIN_DMA_BLOCK;
    CHECK(canRun(kBoth, false, false) == "both");
    CHECK(canRun(kBoth - 1, false, false) == (kBle < kBoth ? "either" : "wifi"));
    CHECK(canRun(kBle - 1, false, false) == "wifi"); // the BLE tab must refuse here
    CHECK(canRun(kWifi - 1, false, false) == "neither");
    // Live radios hold their memory already: a running pair is never "neither".
    CHECK(canRun(2048, true, true) == "both");
    CHECK(canRun(31732, true, false) == "wifi"); // the HW crash point
    CHECK(canRun(2048, false, true) == "ble");
    CHECK(canRun(kWifi, false, true) == "both"); // detector order: WiFi after BLE

    auto reason = [](size_t dma, bool running, bool wifiUp, bool bleUp) {
        return std::string(radioReasonFor(dma, running, wifiUp, bleUp));
    };
    CHECK(reason(22516, true, true, true) == "ok"); // detector from a fresh boot
    CHECK(reason(6132, true, true, true) == "low_memory"); // both up after Sniffer
    CHECK(reason(31732, true, true, false) == "degraded");
    CHECK(reason(2048, true, false, true) == "degraded");
    CHECK(reason(2048, false, false, false) == "ok"); // nothing running, nothing starved

    // The block left after Sniffer: one radio at a time, never both (HW-measured).
    CHECK(canRun(31732, false, false) != "both");
    g_largestDmaBlock = 31732;
    CHECK(!radioHasMemForCoexist());
    g_largestDmaBlock = 53236; // after a clean stop
    CHECK(radioHasMemForCoexist());

    // Status is polled, so asking must not change radio state.
    g_wifiGetModeResult = 0;
    int stops3 = g_wifiStopCalls, deinits3 = g_wifiDeinitCalls;
    (void)radioCanRun();
    CHECK(g_wifiStopCalls == stops3 && g_wifiDeinitCalls == deinits3 && radioWifiDriverUp());

    std::printf("%d checks, %d failures\n", checks, fails);
    return fails ? 1 : 0;
}
