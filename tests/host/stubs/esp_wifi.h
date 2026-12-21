// Host stub for esp_wifi.h — types/signatures detector.cpp uses.
// NOTE: wifi_promiscuous_pkt_t::payload is a fixed 512-byte array here
// (real ESP-IDF is a flexible array member) so tests can build frames
// on the stack. Field names/types detector.cpp reads are the real ones.
#pragma once
#include <cstdint>

typedef int esp_err_t;
constexpr esp_err_t ESP_OK = 0;
constexpr esp_err_t ESP_ERR_WIFI_INIT_STATE = 0x3002;
inline const char *esp_err_to_name(esp_err_t) { return "stub"; }

typedef enum { WIFI_MODE_NULL = 0, WIFI_MODE_STA, WIFI_MODE_AP, WIFI_MODE_APSTA } wifi_mode_t;
typedef enum { WIFI_STORAGE_RAM = 0, WIFI_STORAGE_FLASH } wifi_storage_t;
typedef enum { WIFI_SECOND_CHAN_NONE = 0 } wifi_second_chan_t;
typedef enum { WIFI_PKT_MGMT = 0, WIFI_PKT_CTRL, WIFI_PKT_DATA, WIFI_PKT_MISC } wifi_promiscuous_pkt_type_t;

#define WIFI_PROMIS_FILTER_MASK_MGMT (1u << 0)
#define WIFI_PROMIS_FILTER_MASK_DATA (1u << 2)

struct wifi_init_config_t { int dummy; };
#define WIFI_INIT_CONFIG_DEFAULT() (wifi_init_config_t{0})

struct wifi_promiscuous_filter_t { uint32_t filter_mask; };

struct wifi_pkt_rx_ctrl_t {
    int8_t rssi;
    uint8_t channel;
    uint16_t sig_len;
};
struct wifi_promiscuous_pkt_t {
    wifi_pkt_rx_ctrl_t rx_ctrl;
    uint8_t payload[512];
};

typedef void (*wifi_promiscuous_cb_t)(void *buf, wifi_promiscuous_pkt_type_t type);

inline esp_err_t esp_wifi_init(const wifi_init_config_t *) { return ESP_OK; }
inline esp_err_t esp_wifi_set_storage(wifi_storage_t) { return ESP_OK; }
inline esp_err_t esp_wifi_set_mode(wifi_mode_t) { return ESP_OK; }
inline esp_err_t esp_wifi_start() { return ESP_OK; }
inline esp_err_t esp_wifi_set_promiscuous_filter(const wifi_promiscuous_filter_t *) { return ESP_OK; }
inline esp_err_t esp_wifi_set_promiscuous_rx_cb(wifi_promiscuous_cb_t) { return ESP_OK; }
inline esp_err_t esp_wifi_set_promiscuous(bool) { return ESP_OK; }
inline esp_err_t esp_wifi_set_channel(uint8_t, wifi_second_chan_t) { return ESP_OK; }
