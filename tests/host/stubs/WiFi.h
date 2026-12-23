// Host stub for WiFi.h. The real header pulls in the Arduino WiFi API; the
// host tests that include radio_mem.h only need WiFi mode queries, which live
// in esp_wifi.h here (the WiFi object itself is stubbed in
// core/wifi/wifi_common.h).
#pragma once
#include <Arduino.h>
#include <esp_wifi.h>
