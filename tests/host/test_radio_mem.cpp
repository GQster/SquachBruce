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

    std::printf("%d checks, %d failures\n", checks, fails);
    return fails ? 1 : 0;
}
