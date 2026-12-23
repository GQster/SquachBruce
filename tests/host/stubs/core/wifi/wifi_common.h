// Host stub for core/wifi/wifi_common.h.
#pragma once
#include <esp_wifi.h>
inline void ensureWifiPlatform() {}
inline void wifiDisconnect() {}
inline bool wifiConnected = false;
struct WiFiStub {
    wifi_mode_t getMode() const { return WIFI_MODE_NULL; }
};
inline WiFiStub WiFi;
