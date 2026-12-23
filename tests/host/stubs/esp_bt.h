// Host stub for esp_bt.h - only the controller status used by the radio
// memory gates (radio_mem.h). Tests set g_btStatus.
#pragma once

typedef enum {
    ESP_BT_CONTROLLER_STATUS_IDLE = 0,
    ESP_BT_CONTROLLER_STATUS_INITED,
    ESP_BT_CONTROLLER_STATUS_ENABLED,
} esp_bt_controller_status_t;

inline esp_bt_controller_status_t g_btStatus = ESP_BT_CONTROLLER_STATUS_IDLE;
inline esp_bt_controller_status_t esp_bt_controller_get_status(void) { return g_btStatus; }
