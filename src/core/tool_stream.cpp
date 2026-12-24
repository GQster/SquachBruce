// See tool_stream.h for the protocol and arbitration rules.
#include "tool_stream.h"

#include "core/menu_snapshot.h"
#include "core/radio_mem.h"
#include "core/serial_json.h"
#include "core/wifi/webInterface.h"
#include "core/wifi/wifi_common.h"
#include "modules/detector/detector.h"
#include "modules/wifi/crack_capture.h"

#include <NimBLEAdvertisedDevice.h>
#include <NimBLEDevice.h>
#include <NimBLEScan.h>
#include <WiFi.h>
#include <algorithm>
#include <esp_wifi.h>
#include <freertos/idf_additions.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#include <globals.h>
#include <map>
#include <set>
#include <math.h>
#include <nvs_flash.h>
#include <string.h>

// WiFite panel is a headless driver over the lib/BruceWifite backend, which only
// builds for ESP32-S3 (non-LITE) -- same guard as modules/wifi/wifite.cpp.
#if defined(CONFIG_IDF_TARGET_ESP32S3) && !defined(LITE_VERSION)
#include <bruce_wifite.h>
#include <bruce_wifite_platform.h>
#include <deque>
#define TOOL_WIFITE 1
#endif

namespace {

// Signal = a general RSSI monitor: scans ALL nearby WiFi APs + BLE devices at
// once (not just detector signatures) and streams their signal strength, for
// Faraday-cage testing, tracking, etc. BLE reuses the Ble engine's NimBLE
// callback (panels are mutually exclusive, so the shared bleDevs never races).
enum class Panel : uint8_t { None, Sdr, Channel, Sniffer, EvilPortal, Ble, Signal, Wifite, Karma };

SemaphoreHandle_t mx = nullptr;    // guards panel/feed/engine state below
SemaphoreHandle_t opMx = nullptr;  // serializes start/stop/menu-select ops
struct Lock {
    Lock() {
        if (!mx) mx = xSemaphoreCreateRecursiveMutex();
        if (mx) xSemaphoreTakeRecursive(mx, portMAX_DELAY);
    }
    ~Lock() {
        if (mx) xSemaphoreGiveRecursive(mx);
    }
};
struct OpLock {
    OpLock() {
        if (!opMx) opMx = xSemaphoreCreateRecursiveMutex();
        if (opMx) xSemaphoreTakeRecursive(opMx, portMAX_DELAY);
    }
    ~OpLock() {
        if (opMx) xSemaphoreGiveRecursive(opMx);
    }
};

Panel panel = Panel::None;
TaskHandle_t streamTask = nullptr;

// ---- screen mirror state ----
bool screenOn = false;
bool loggingWasOn = false;
uint8_t *screenBuf = nullptr;
const size_t SCREEN_BUF_BYTES = (size_t)MAX_LOG_ENTRIES * MAX_LOG_SIZE + 16;
uint32_t screenSeq = 0;
uint32_t lastHash = 0;
size_t lastSize = 0;
bool haveFrame = false;

// ---- direct-engine state (channel/sniffer/ble) ----
volatile bool engineRun = false;
TaskHandle_t engineTask = nullptr;
Panel enginePanel = Panel::None;

// channel analyzer (mirrors modules/wifi/channel_analyzer.cpp)
volatile uint32_t caBytes = 0;
volatile uint32_t caPkts = 0;
volatile int caRssiPeak = -128;
uint8_t chLoad[11] = {0};
uint8_t chPeak[11] = {0};
int8_t chRssi[11] = {0};
volatile uint8_t chCurrent = 1;
volatile uint16_t chDwellMs = 350;

// sniffer stats
volatile uint32_t snPackets = 0; // frames matching the mode filter
volatile uint32_t snEapol = 0;
volatile uint32_t snHandshakes = 0;
volatile uint32_t snBeacons = 0;
volatile uint32_t snDeauth = 0;
volatile uint8_t snChannel = 1;
volatile uint8_t snMode = 0;    // 0=full 1=handshakes 2=deauth
volatile uint8_t snFixedCh = 0; // 0 = hop 1..13
struct HsTrack {
    uint8_t bssid[6] = {0};
    uint8_t mask = 0; // bit (msg-1) per EAPOL message seen
    bool counted = false;
    bool used = false;
};
HsTrack hsTrack[32];
portMUX_TYPE hsMux = portMUX_INITIALIZER_UNLOCKED;

// Scan results live in PSRAM when the board has it. malloc() serves anything under
// 4 KiB from internal RAM, so a few hundred small nodes and Strings would come out
// of the same pool the two radios run on, which has only ~30 KiB left to give.
template <class T> struct PsramAlloc {
    using value_type = T;
    PsramAlloc() = default;
    template <class U> PsramAlloc(const PsramAlloc<U> &) {}
    T *allocate(size_t n) {
        void *p = heap_caps_malloc_prefer(n * sizeof(T), 2, MALLOC_CAP_SPIRAM, MALLOC_CAP_8BIT);
        if (!p) abort(); // same outcome as a failed operator new in this build
        return static_cast<T *>(p);
    }
    void deallocate(T *p, size_t) { heap_caps_free(p); }
    template <class U> bool operator==(const PsramAlloc<U> &) const { return true; }
    template <class U> bool operator!=(const PsramAlloc<U> &) const { return false; }
};
template <class V>
using ScanMap = std::map<uint64_t, V, std::less<uint64_t>, PsramAlloc<std::pair<const uint64_t, V>>>;
template <class R> using RowVec = std::vector<R, PsramAlloc<R>>;

// ble scan results, keyed by MAC packed big-endian
struct BleDev {
    char name[33] = {0};
    int rssi = -127;
    uint32_t lastMs = 0;
};
ScanMap<BleDev> bleDevs;

// signal monitor (Panel::Signal): every nearby WiFi AP by BSSID (big-endian),
// refreshed by a scan task; the BLE side reuses bleDevs via the NimBLE callback.
struct SigAp {
    char ssid[33] = {0};
    int rssi = -127;
    uint8_t ch = 0;
    uint32_t lastMs = 0;
};
ScanMap<SigAp> sigAps;
volatile bool sigScanning = false;
// MACs the client locked: always streamed even below the top-20 cap so their RSSI
// chart never gaps (keyed like sigAps/bleDevs: first printed octet in bits 40..47).
std::set<uint64_t> sigPins;

// Parse "AA:BB:CC:DD:EE:FF" (':' or '-' optional) into the big-endian uint64 key.
static bool macStrToKey(const String &s, uint64_t &out) {
    uint64_t k = 0;
    int bytes = 0, hi = -1;
    for (size_t i = 0; i < s.length(); i++) {
        char c = s[i];
        if (c == ':' || c == '-' || c == ' ') continue;
        int d;
        if (c >= '0' && c <= '9') d = c - '0';
        else if (c >= 'a' && c <= 'f') d = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') d = c - 'A' + 10;
        else return false;
        if (hi < 0) hi = d;
        else { k = (k << 8) | (uint64_t)(hi * 16 + d); hi = -1; bytes++; }
    }
    if (bytes != 6 || hi >= 0) return false;
    out = k;
    return true;
}

// ---- publish-hook feeds (sdr/evilportal) ----
float sdrFreqMHz = 0;
uint8_t sdrBins[128] = {0};
uint32_t sdrLastMs = 0;
String evilSsid;
int evilClients = 0;
int evilVictims = 0;
std::vector<ToolCred> evilCreds;
uint32_t evilLastMs = 0;
KarmaStats karmaStats;
uint32_t karmaLastMs = 0;
volatile bool karmaStopReq = false;
// Karma Options (slice 1b): async requests from the phone `tool set`, applied + cleared
// by the Karma loop each iteration (same pattern as karmaStopReq). -1 = no request.
volatile int karmaChannelReq = -1;   // 1..13 = set this manual channel (implies manual hop)
volatile int karmaHopReq = -1;       // 0 = manual, 1 = auto
volatile int karmaPauseReq = -1;     // 0 = resume, 1 = pause

const char *panelName(Panel p) {
    switch (p) {
        case Panel::Sdr: return "sdr";
        case Panel::Channel: return "channel";
        case Panel::Sniffer: return "sniffer";
        case Panel::EvilPortal: return "evilportal";
        case Panel::Ble: return "ble";
        case Panel::Signal: return "signal";
        case Panel::Wifite: return "wifite";
        case Panel::Karma: return "karma";
        default: return "none";
    }
}

bool fresh(uint32_t lastMs, uint32_t windowMs) {
    return lastMs != 0 && (millis() - lastMs) < windowMs;
}

// Caller holds Lock (or accepts a racy read of volatile flags).
bool runningLocked() {
    switch (panel) {
        case Panel::Sdr: return fresh(sdrLastMs, 2000);
        case Panel::EvilPortal: return fresh(evilLastMs, 5000);
        case Panel::Karma: return fresh(karmaLastMs, 3000);
        case Panel::Channel:
        case Panel::Sniffer: return engineRun && engineTask != nullptr;
        case Panel::Ble: return engineRun;
        case Panel::Signal: return engineRun;
        case Panel::Wifite: return engineRun;
        default: return false;
    }
}

// One press, not a held button: assert the flag and stop as soon as the
// consumer's check() clears it, so SDR tuning steps exactly once. The
// input task clears stale flags after ~75 ms, so re-assert a few times
// if nobody consumed it yet (menu/tool loop busy drawing).
void singlePress(volatile bool &flag) {
    for (int attempt = 0; attempt < 4; attempt++) {
        AnyKeyPress = true;
        SerialCmdPress = true;
        flag = true;
        uint32_t t0 = millis();
        while (millis() - t0 < 60) {
            if (!flag) return; // consumed
            vTaskDelay(pdMS_TO_TICKS(2));
        }
    }
    flag = false;
}

// ---------------------------------------------------------------- screen
bool ensureScreenBuf() {
    if (screenBuf) return true;
    if (psramFound()) screenBuf = (uint8_t *)ps_malloc(SCREEN_BUF_BYTES);
    if (!screenBuf) screenBuf = (uint8_t *)malloc(SCREEN_BUF_BYTES);
    return screenBuf != nullptr;
}

void ensureLogging() {
    // setLogging(true) is idempotent now; this also re-enables capture
    // after stopWebUi() turned it off under a running mirror.
    if (!tft.getLogging()) tft.setLogging(true);
}

// Capture the binlog; returns true (and bumps seq) if it changed since
// the last capture. Caller holds Lock; json built outside the lock from
// the returned copy so serial writes never block publish hooks.
bool captureScreen(String &dataB64, uint32_t &seqOut, int &wOut, int &hOut) {
    ensureLogging();
    if (!ensureScreenBuf()) return false;
    size_t size = 0;
    tft.getBinLog(screenBuf, size);
    if (size > SCREEN_BUF_BYTES) size = SCREEN_BUF_BYTES;
    uint32_t hash = 2166136261u; // FNV-1a
    for (size_t i = 0; i < size; i++) {
        hash ^= screenBuf[i];
        hash *= 16777619u;
    }
    bool changed = !haveFrame || hash != lastHash || size != lastSize;
    if (changed) {
        lastHash = hash;
        lastSize = size;
        haveFrame = true;
        screenSeq++;
    }
    dataB64 = b64Encode(screenBuf, size);
    seqOut = screenSeq;
    wOut = tft.width();
    hOut = tft.height();
    return changed;
}

// ---------------------------------------------------------------- engines
void IRAM_ATTR channelRxCb(void *buf, wifi_promiscuous_pkt_type_t type) {
    const wifi_promiscuous_pkt_t *pkt = (const wifi_promiscuous_pkt_t *)buf;
    if (!pkt) return;
    caPkts++;
    caBytes += pkt->rx_ctrl.sig_len;
    if (pkt->rx_ctrl.rssi > caRssiPeak) caRssiPeak = pkt->rx_ctrl.rssi;
}

// EAPOL detection/classification mirrors modules/wifi/sniffer.cpp
// (isItEAPOL/classifyEapolMessage): LLC/SNAP ethertype 0x888E at offset
// 24, or 26 for QoS data frames; message number from Key Information.
int eapolMessage(const uint8_t *f, uint16_t len) {
    if (len < 36) return -1;
    int qos = ((f[0] & 0x0F) == 0x08) ? 2 : 0;
    const uint8_t *llc = f + 24 + qos;
    if (!(llc[0] == 0xAA && llc[1] == 0xAA && llc[2] == 0x03 && llc[3] == 0x00 && llc[4] == 0x00 &&
          llc[5] == 0x00 && llc[6] == 0x88 && llc[7] == 0x8E))
        return -1;
    int keyInfoOff = 24 + qos + 8 + 4 + 1;
    if (len < keyInfoOff + 2) return 0; // EAPOL, message unknown
    uint16_t keyInfo = (f[keyInfoOff] << 8) | f[keyInfoOff + 1];
    bool install = keyInfo & (1 << 6);
    bool ack = keyInfo & (1 << 7);
    bool mic = keyInfo & (1 << 8);
    bool secure = keyInfo & (1 << 9);
    if (ack && !mic && !install) return 1;
    if (!ack && mic && !install && !secure) return 2;
    if (ack && mic && install) return 3;
    if (!ack && mic && !install && secure) return 4;
    return 0;
}

void noteEapol(const uint8_t *f, int msg) {
    if (msg < 1 || msg > 4) return;
    // addr3 is the BSSID for the AP<->STA data frames EAPOL rides on;
    // distinct-BSSID complete M1..M4 sets count as handshakes. This is
    // a stats panel only -- pcap capture stays with the Bruce Sniffer.
    portENTER_CRITICAL(&hsMux);
    HsTrack *slot = nullptr;
    HsTrack *freeSlot = nullptr;
    for (auto &t : hsTrack) {
        if (t.used && memcmp(t.bssid, f + 16, 6) == 0) {
            slot = &t;
            break;
        }
        if (!t.used && !freeSlot) freeSlot = &t;
    }
    if (!slot) slot = freeSlot ? freeSlot : &hsTrack[0]; // full: recycle
    if (!slot->used || memcmp(slot->bssid, f + 16, 6) != 0) {
        memcpy(slot->bssid, f + 16, 6);
        slot->mask = 0;
        slot->counted = false;
        slot->used = true;
    }
    slot->mask |= (uint8_t)(1 << (msg - 1));
    if (slot->mask == 0x0F && !slot->counted) {
        slot->counted = true;
        snHandshakes++;
    }
    portEXIT_CRITICAL(&hsMux);
}

void IRAM_ATTR snifferRxCb(void *buf, wifi_promiscuous_pkt_type_t type) {
    const wifi_promiscuous_pkt_t *pkt = (const wifi_promiscuous_pkt_t *)buf;
    if (!pkt) return;
    const uint8_t *f = pkt->payload;
    uint16_t len = pkt->rx_ctrl.sig_len;
    if (len < 10) return;
    uint8_t ftype = (f[0] & 0x0C) >> 2;
    uint8_t subtype = (f[0] & 0xF0) >> 4;
    bool isBeacon = ftype == 0 && subtype == 8;
    bool isDeauth = ftype == 0 && subtype == 12;
    int eapol = (ftype == 2) ? eapolMessage(f, len) : -1;
    bool isEapol = eapol >= 0;
    if (isBeacon) snBeacons++;
    if (isDeauth) snDeauth++;
    if (isEapol) {
        snEapol++;
        noteEapol(f, eapol);
    }
    // packets = frames matching the mode filter; the named counters
    // above always count everything actually seen.
    uint8_t mode = snMode;
    if (mode == 0 || (mode == 1 && (isEapol || isBeacon)) || (mode == 2 && isDeauth)) snPackets++;
}

// Tolerant promiscuous bring-up, same shape as the detector/channel
// analyzer: the panel owns the radio, so WebUI/AP come down first.
bool startWifiPromiscuous(wifi_promiscuous_cb_t cb) {
    cleanlyStopWebUiForWiFiFeature();
    radioForceWifiDown();
    ensureWifiPlatform();
    nvs_flash_init();
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_err_t e = esp_wifi_init(&cfg);
    if (e != ESP_OK && e != ESP_ERR_WIFI_INIT_STATE) {
        Serial.printf("[tool] wifi_init: %s\n", esp_err_to_name(e));
        return false;
    }
    esp_wifi_set_storage(WIFI_STORAGE_RAM);
    esp_wifi_set_mode(WIFI_MODE_STA);
    e = esp_wifi_start();
    if (e != ESP_OK && e != ESP_ERR_WIFI_INIT_STATE) {
        Serial.printf("[tool] wifi_start: %s\n", esp_err_to_name(e));
        return false;
    }
    wifi_promiscuous_filter_t filt = {};
    filt.filter_mask = WIFI_PROMIS_FILTER_MASK_ALL;
    esp_wifi_set_promiscuous_filter(&filt);
    esp_wifi_set_promiscuous_rx_cb(cb);
    if (esp_wifi_set_promiscuous(true) != ESP_OK) return false;
    return true;
}

void stopWifiPromiscuous() {
    esp_wifi_set_promiscuous(false);
    esp_wifi_set_promiscuous_rx_cb(nullptr);
    // Raw esp_wifi_init() above: Arduino reports mode NULL for it, so
    // wifiDisconnect() alone is a no-op and leaves the driver's buffers held.
    radioForceWifiDown();
}

void channelTaskFn(void *) {
    int idx = 0;
    while (engineRun) {
        uint8_t ch = (uint8_t)(idx + 1); // sweep 1..11
        chCurrent = ch;
        caBytes = 0;
        caPkts = 0;
        caRssiPeak = -128;
        esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
        uint32_t t0 = millis();
        while (engineRun && millis() - t0 < chDwellMs) vTaskDelay(pdMS_TO_TICKS(10));
        if (!engineRun) break;
        // Airtime estimate identical to channel_analyzer.cpp: bytes at
        // a conservative ~6 Mbps baseline + per-frame overhead.
        uint32_t airtimeUs = (caBytes * 8UL) / 6UL + caPkts * 60UL;
        uint32_t dwellUs = (uint32_t)chDwellMs * 1000UL;
        uint32_t load = dwellUs ? (airtimeUs * 100UL / dwellUs) : 0;
        if (load > 100) load = 100;
        {
            Lock lock;
            chLoad[idx] = (uint8_t)load;
            if (chLoad[idx] > chPeak[idx]) chPeak[idx] = chLoad[idx];
            chRssi[idx] = (caRssiPeak == -128) ? 0 : (int8_t)caRssiPeak;
        }
        idx = (idx + 1) % 11;
    }
    engineTask = nullptr;
    vTaskDelete(nullptr);
}

void snifferTaskFn(void *) {
    uint8_t hop = 1;
    uint8_t applied = 0;
    uint32_t lastHop = 0;
    while (engineRun) {
        uint8_t fixed = snFixedCh;
        if (fixed) {
            if (applied != fixed) {
                esp_wifi_set_channel(fixed, WIFI_SECOND_CHAN_NONE);
                snChannel = fixed;
                applied = fixed;
            }
        } else if (millis() - lastHop >= 250) {
            lastHop = millis();
            esp_wifi_set_channel(hop, WIFI_SECOND_CHAN_NONE);
            snChannel = hop;
            applied = hop;
            hop = hop >= 13 ? 1 : hop + 1;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    engineTask = nullptr;
    vTaskDelete(nullptr);
}

// BLE advert name from raw AD payload (same approach as the detector:
// no std::string work beyond the map update in the NimBLE callback).
const uint8_t *adFind(const uint8_t *p, size_t len, uint8_t adType, size_t *outLen) {
    size_t i = 0;
    while (i + 1 < len) {
        uint8_t fieldLen = p[i];
        if (fieldLen == 0 || i + 1 + fieldLen > len) break;
        if (p[i + 1] == adType) {
            *outLen = fieldLen - 1;
            return p + i + 2;
        }
        i += 1 + fieldLen;
    }
    *outLen = 0;
    return nullptr;
}

class ToolBleCallbacks : public NimBLEScanCallbacks {
    void onDiscovered(const NimBLEAdvertisedDevice *adv) override { handle(adv); }
    void onResult(const NimBLEAdvertisedDevice *adv) override { handle(adv); }
    void handle(const NimBLEAdvertisedDevice *adv) {
        if (!engineRun || (enginePanel != Panel::Ble && enginePanel != Panel::Signal)) return;
        // NimBLE address is LSB-first; flip to printed order (detector).
        const uint8_t *raw = adv->getAddress().getBase()->val;
        uint64_t key = 0;
        for (int i = 0; i < 6; i++) key = (key << 8) | raw[5 - i];
        char name[33] = {0};
        const std::vector<uint8_t> &pl = adv->getPayload();
        size_t n = 0;
        const uint8_t *v = adFind(pl.data(), pl.size(), 0x09, &n); // complete name
        if (!v) v = adFind(pl.data(), pl.size(), 0x08, &n);        // shortened
        if (v) {
            if (n > 32) n = 32;
            memcpy(name, v, n);
        }
        Lock lock;
        BleDev &d = bleDevs[key];
        if (name[0]) memcpy(d.name, name, sizeof(d.name));
        d.rssi = adv->getRSSI();
        d.lastMs = millis();
        if (bleDevs.size() > 256) { // bound memory in dense RF environments
            uint32_t now = millis();
            for (auto it = bleDevs.begin(); it != bleDevs.end();) {
                if (now - it->second.lastMs > 15000) it = bleDevs.erase(it);
                else ++it;
            }
        }
    }
};
ToolBleCallbacks bleCallbacks;

// BLE scan for the Ble and Signal panels. The panel only shuts the stack down on
// stop if it was the one to bring it up (BLE API may already own it).
bool panelOwnsBle = false;
bool panelBleOn = false;

void stopPanelBle() {
    if (!panelBleOn) return;
    panelBleOn = false;
    if (NimBLEScan *scan = NimBLEDevice::getScan()) scan->stop();
    // Full teardown, like the detector: an initialized stack keeps ~60 KiB of
    // internal RAM that the next panel needs.
    if (panelOwnsBle) NimBLEDevice::deinit(true);
    panelOwnsBle = false;
}

bool startPanelBle(String &err) {
    const bool wasUp = radioBleControllerUp();
    if (NimBLEDevice::getAdvertising() && NimBLEDevice::getAdvertising()->isAdvertising())
        NimBLEDevice::getAdvertising()->stop();
    if (!NimBLEDevice::init("")) {
        NimBLEDevice::deinit(true); // a half-started controller wedges later BLE use
        err = "ble init failed (memory)";
        return false;
    }
    panelOwnsBle = !wasUp;
    panelBleOn = true;
    NimBLEScan *scan = NimBLEDevice::getScan();
    if (!scan) {
        stopPanelBle();
        err = "ble scan unavailable";
        return false;
    }
    scan->setScanCallbacks(&bleCallbacks);
    scan->setActiveScan(true);
    scan->setInterval(100);
    scan->setWindow(99);
    scan->setDuplicateFilter(false);
    scan->setMaxResults(0);
    scan->start(0, false, false); // scan forever
    return true;
}

// Signal-monitor WiFi side, sharing the board with a live BLE scan. Both the
// bring-up and the scan stay on the raw driver: default WiFi buffers plus
// Arduino's WiFi layer ran the heap down to ~100 bytes and reset the board within
// 15 s (HW-measured from a fresh boot). Same lean buffer counts as the detector.
#if !defined(LITE_VERSION)
bool startSignalWifi(String &err) {
    if (!radioHasMemForWifi()) {
        err = "not enough memory for WiFi next to BLE";
        return false;
    }
    ensureWifiPlatform();
    nvs_flash_init();
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    cfg.dynamic_rx_buf_num = 6; // >= rx_ba_win
    cfg.static_tx_buf_num = 2;
    cfg.mgmt_sbuf_num = 6; // driver minimum
    esp_err_t e = esp_wifi_init(&cfg);
    if (e == ESP_OK) {
        esp_wifi_set_storage(WIFI_STORAGE_RAM);
        esp_wifi_set_mode(WIFI_MODE_STA);
        e = esp_wifi_start();
    }
    if (e != ESP_OK) {
        err = String("wifi bring-up failed: ") + esp_err_to_name(e);
        radioForceWifiDown();
        return false;
    }
    return true;
}

// Blocking scans on a loop; stopEngine() calls esp_wifi_scan_stop() to cut one
// short. Results merge into sigAps keyed by BSSID and age out.
void signalWifiTaskFn(void *) {
    constexpr uint16_t MAX_RECS = 64;
    auto *recs = (wifi_ap_record_t *)heap_caps_malloc_prefer(
        MAX_RECS * sizeof(wifi_ap_record_t), 2, MALLOC_CAP_SPIRAM, MALLOC_CAP_8BIT
    );
    while (engineRun && recs) {
        wifi_scan_config_t sc = {};
        sc.show_hidden = true;
        sigScanning = true;
        esp_err_t e = esp_wifi_scan_start(&sc, true);
        sigScanning = false;
        uint16_t n = MAX_RECS;
        if (e == ESP_OK && engineRun && esp_wifi_scan_get_ap_records(&n, recs) == ESP_OK) {
            uint32_t now = millis();
            Lock lock;
            for (int i = 0; i < n; i++) {
                uint64_t key = 0;
                for (int k = 0; k < 6; k++) key = (key << 8) | recs[i].bssid[k];
                SigAp &a = sigAps[key];
                strlcpy(a.ssid, (const char *)recs[i].ssid, sizeof(a.ssid));
                a.rssi = recs[i].rssi;
                a.ch = recs[i].primary;
                a.lastMs = now;
            }
            for (auto it = sigAps.begin(); it != sigAps.end();) {
                if (now - it->second.lastMs > 20000) it = sigAps.erase(it);
                else ++it;
            }
        } else {
            esp_wifi_clear_ap_list();
        }
        for (int w = 0; w < 50 && engineRun; w++) vTaskDelay(pdMS_TO_TICKS(20)); // ~1 s gap
    }
    free(recs);
    engineTask = nullptr;
    vTaskDelete(nullptr);
}
#endif // !LITE_VERSION

#ifdef TOOL_WIFITE
// ---- WiFite panel: headless WPS auditing engine, streamed as JSON -----------
// Drives the lib/BruceWifite backend (wifite_start/poll/cancel/finished/free)
// from the engine task instead of the blocking TFT App in modules/wifi/wifite.cpp,
// so the phone renders a real scan table + action buttons + log (no screen
// scraping). The job lifecycle lives entirely on the engine task; toolPanelSet
// (serial task) only posts a request.
WifiteJob *wfJob = nullptr;        // owned by the engine task
WifiteJob *wfZombie = nullptr;     // a job that outlived forced teardown; reaped lazily
std::vector<WfTarget> wfTargets;   // scan results, upserted by BSSID
std::deque<String> wfLog;          // recent log lines (ring)
String wfResult;                   // last PIN/key result line (backend-prefixed)
String wfError;                    // last error, surfaced prominently on the page
uint8_t wfSelMac[6] = {0};         // selected target BSSID: identity survives reorder
bool wfHasSel = false;             // a target is selected
volatile bool wfScanning = false;  // a scan sweep is running
volatile bool wfBusy = false;      // an attack job is running
volatile bool wfStopping = false;  // cancel issued, awaiting finished() before free
const char *wfModeName = "idle";   // current activity, for the page
enum class WfReq : uint8_t { None, Rescan, Attack, Stop };
WfReq wfReq = WfReq::None;         // pending request from toolPanelSet
WifiteMode wfReqMode = WifiteAuto;
char wfReqPin[9] = {0};

const char *wfModeStr(WifiteMode m) {
    return m == WifitePixie      ? "pixie"
         : m == WifiteBruteforce ? "bruteforce"
         : m == WifiteVerifyPin  ? "verifypin"
         : m == WifitePixieFull  ? "pixiefull"
         : m == WifiteScan       ? "scan"
                                 : "auto";
}
bool wfParseMac(const String &s, uint8_t out[6]) {
    if (s.length() != 17) return false;
    auto hex = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (int i = 0; i < 6; i++) {
        if (i && s[i * 3 - 1] != ':') return false;
        int hi = hex(s[i * 3]), lo = hex(s[i * 3 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return true;
}
void wfPushLog(const char *text) {
    if (!text || !text[0]) return;
    wfLog.push_back(String(text));
    while (wfLog.size() > 80) wfLog.pop_front();
}
void wfUpsertTarget(const WfTarget &t) {
    // The same AP emits many events (RSSI/client changes + a final snapshot):
    // upsert by BSSID so the list never grows a duplicate row.
    for (auto &e : wfTargets)
        if (memcmp(e.bssid, t.bssid, 6) == 0) { e = t; return; }
    if (wfTargets.size() < WF_TARGET_MAX) wfTargets.push_back(t);
}
// Reap a job parked by a timed-out forced teardown -- without cross-task force-free.
// Drain its queue first (a producer blocked on the 24-deep queue never sets
// finished() until someone drains it -- the likely late-finish mechanism), then
// free + restore the platform once finished(). Returns true when no zombie remains
// (safe to start a new engine); false means it is still winding down, try again.
bool wfReapZombie() {
    if (!wfZombie) return true;
    WifiteEvent ev;
    while (wifite_poll(wfZombie, &ev)) { }   // unblock a queue-full producer
    if (!wifite_finished(wfZombie)) return false;
    wifite_free(wfZombie);
    wfZombie = nullptr;
    wf_platform_restore();                    // lease released at finish; frees the DMA
    return true;
}
// Single-engine-task WPS driver. Strict job serialization (backend contract:
// "cancel is nonblocking; free ONLY after finished"): a new job is NEVER started
// while a previous one is tearing down -- the start is deferred until finished()
// lands and the job is freed, so the platform lease is never double-acquired.
void wifiteTaskFn(void *) {
    bool wantStart = false;          // a scan/attack is queued, deferred until idle
    WifiteMode startMode = WifiteScan;
    char startPin[9] = {0};
    WfTarget startTgt;
    bool startHasTgt = false;
    bool clearOnStart = false;       // rescan clears the table when the scan begins

    while (engineRun) {
        // 1) Drain the active job FULLY (the backend's final-snapshot loop blocks
        //    its own task until events are consumed; a shallow drain stalls it).
        if (wfJob) {
            WifiteEvent ev;
            for (int drained = 0; engineRun && drained < 64 && wifite_poll(wfJob, &ev); drained++) {
                Lock lock;
                if (ev.type == WifiteTarget) wfUpsertTarget(ev.target);
                else if (ev.type == WifiteResult) { wfResult = ev.text; wfPushLog(ev.text); }
                else wfPushLog(ev.text);
            }
            // 2) Finished -> free + clear flags (scanning flips off at finished(),
            //    never on a page timer).
            if (wifite_finished(wfJob)) {
                wifite_free(wfJob);
                wfJob = nullptr;
                Lock lock;
                const char *done = wfStopping ? "stopped" : (wfScanning ? "scan complete" : "attack done");
                wfScanning = false;
                wfBusy = false;
                wfStopping = false;
                wfModeName = "idle";
                wfPushLog(done);
            }
        }

        // 3) Pick up at most one pending request (non-blocking).
        WfReq req;
        WifiteMode mode;
        char pin[9];
        {
            Lock lock;
            req = wfReq;
            mode = wfReqMode;
            memcpy(pin, wfReqPin, sizeof(pin));
            wfReq = WfReq::None;
        }
        if (req == WfReq::Stop) {
            wantStart = false;                       // drop any deferred start
            if (wfJob) {
                wifite_cancel(wfJob);
                Lock lock; wfStopping = true; wfModeName = "stopping";
            } else {
                Lock lock; wfScanning = false; wfBusy = false; wfModeName = "idle";
            }
        } else if (req == WfReq::Rescan) {
            if (wfJob) { wifite_cancel(wfJob); Lock lock; wfStopping = true; wfModeName = "stopping"; }
            wantStart = true; startMode = WifiteScan; startHasTgt = false;
            startPin[0] = 0; clearOnStart = true;
            Lock lock; wfError = "";
        } else if (req == WfReq::Attack) {
            // Resolve the selection by stored BSSID so a mid-scan reorder can never
            // retarget the attack to a different AP.
            WfTarget tgt;
            bool have = false;
            {
                Lock lock;
                if (wfHasSel)
                    for (auto &e : wfTargets)
                        if (memcmp(e.bssid, wfSelMac, 6) == 0) { tgt = e; have = true; break; }
            }
            if (!have) {
                // wfHasSel but not found = the chosen BSSID vanished (e.g. a
                // rescan dropped it); say so rather than "select a target first".
                Lock lock;
                wfError = wfHasSel ? "selected network gone - pick another"
                                   : "select a target first";
            }
            else {
                if (wfJob) { wifite_cancel(wfJob); Lock lock; wfStopping = true; wfModeName = "stopping"; }
                wantStart = true; startMode = mode; startTgt = tgt; startHasTgt = true;
                memcpy(startPin, pin, sizeof(startPin)); clearOnStart = false;
                Lock lock; wfError = "";
            }
        }

        // 4) Start the deferred job only once the previous one is fully gone, and
        // never as the panel is exiting (engineRun just cleared = ghost start).
        if (wantStart && !wfJob && engineRun) {
            wantStart = false;
            WifiteJob *job = wifite_start(startMode, startHasTgt ? &startTgt : nullptr,
                                          startPin[0] ? startPin : nullptr);
            Lock lock;
            wfJob = job;
            if (startMode == WifiteScan) {
                if (clearOnStart) { wfTargets.clear(); wfHasSel = false; }
                wfResult = "";
                if (job) { wfScanning = true; wfModeName = "scan"; }
                else { wfScanning = false; wfModeName = "idle"; wfError = "scan start failed (wifi busy?)"; }
            } else {
                wfResult = "";
                if (job) { wfBusy = true; wfModeName = wfModeStr(startMode); }
                else { wfBusy = false; wfModeName = "idle";
                       wfError = "attack rejected (bad channel/PIN or AP gone)"; }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(40));
    }

    // Forced teardown (panel stop): cancel, then drain-and-wait (bounded ~6 s) for
    // the job to finish before freeing. The backend releases the platform lease in
    // its own radio_close as it finishes, so a FINISHED job frees + restores here.
    // If it times out (only plausible for an attack with long cancel latency; scans
    // cancel per-dwell in <1 s), park it as a zombie instead of force-freeing it
    // cross-task: wfReapZombie() (next tool start) drains + frees + restores once
    // finished() lands. Never free/restore while the lease is still held.
    if (wfJob) {
        wifite_cancel(wfJob);
        for (int i = 0; i < 600 && !wifite_finished(wfJob); i++) {
            WifiteEvent ev;
            while (wifite_poll(wfJob, &ev)) { }   // discard, keep the job task moving
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        if (wifite_finished(wfJob)) {
            wifite_free(wfJob);
            wfJob = nullptr;
            wf_platform_restore();
        } else {
            wfZombie = wfJob;   // still winding down; reaped later, platform left to the reaper
            wfJob = nullptr;
        }
    } else {
        wf_platform_restore();
    }
    { Lock lock; wfScanning = false; wfBusy = false; wfStopping = false; wfModeName = "idle"; }
    engineTask = nullptr;
    vTaskDelete(nullptr);
}
#endif // TOOL_WIFITE

// Signal panel: the radio to run when both do not fit (the phone's open tab).
bool sigPickWifi = true;

void stopSignalRadios() {
    engineRun = false;
    // The task may be inside a blocking scan: cut it short and wait it out, because
    // the driver is torn down below.
    if (radioWifiDriverUp()) esp_wifi_scan_stop();
    for (int i = 0; i < 500 && engineTask; i++) vTaskDelay(pdMS_TO_TICKS(10));
    stopPanelBle();
    radioForceWifiDown();
    sigScanning = false;
}

// Both radios if they fit (and start), else only the picked one.
bool startSignalRadios(String &err, bool allowBoth = true) {
    cleanlyStopWebUiForWiFiFeature();
    radioForceWifiDown();
#if defined(LITE_VERSION)
    const bool both = false, wantBle = true, wantWifi = false; // no WiFi side in LITE builds
#else
    const bool both = allowBoth && radioHasMemForCoexist();
    const bool wantBle = both || !sigPickWifi, wantWifi = both || sigPickWifi;
#endif
    engineRun = true;
    bool ok = true;
    // BLE first, WiFi second: BLE needs the large contiguous block (see detector).
    if (wantBle) {
        ok = radioHasMemForBle();
        if (!ok) err = radioBleLowMemMsg();
        else ok = startPanelBle(err);
    }
#if !defined(LITE_VERSION)
    if (ok && wantWifi) {
        ok = startSignalWifi(err);
        if (ok) {
            xTaskCreatePinnedToCore(signalWifiTaskFn, "tool-signal", 4096, nullptr, 1, &engineTask, 1);
            if (!engineTask) {
                ok = false;
                err = "engine task create failed";
            }
        }
    }
#endif
    if (ok) return true;
    stopSignalRadios();
    if (!both) return false;
    err = "";
    return startSignalRadios(err, false);
}

// Switch the Signal panel to one radio while it runs. No effect while both are on.
// If the new radio cannot start the old one comes back; with neither, the panel ends.
bool pickSignalRadio(bool wifi, String &err) {
    OpLock op;
    {
        Lock lock;
        if (panel != Panel::Signal) {
            err = "signal panel not running";
            return false;
        }
    }
    const bool previous = sigPickWifi;
    sigPickWifi = wifi;
    if (wifi ? radioWifiDriverUp() : panelBleOn) return true;
    stopSignalRadios();
    {
        Lock lock; // rows from the radio going off would look live
        bleDevs.clear();
        sigAps.clear();
    }
    if (startSignalRadios(err)) return true;
    sigPickWifi = previous;
    String ignored;
    if (!startSignalRadios(ignored)) {
        err += " (signal stopped)";
        enginePanel = Panel::None;
        Lock lock;
        panel = Panel::None;
    }
    return false;
}

bool startEngine(Panel p, String &err) {
    enginePanel = p;
    engineRun = true;
    if (p == Panel::Channel || p == Panel::Sniffer) {
        if (p == Panel::Channel) {
            Lock lock;
            memset(chLoad, 0, sizeof(chLoad));
            memset(chPeak, 0, sizeof(chPeak));
            memset(chRssi, 0, sizeof(chRssi));
        } else {
            snPackets = snEapol = snHandshakes = snBeacons = snDeauth = 0;
            portENTER_CRITICAL(&hsMux);
            memset(hsTrack, 0, sizeof(hsTrack));
            portEXIT_CRITICAL(&hsMux);
        }
        if (!startWifiPromiscuous(p == Panel::Channel ? channelRxCb : snifferRxCb)) {
            engineRun = false;
            enginePanel = Panel::None;
            err = "wifi promiscuous start failed";
            return false;
        }
        xTaskCreatePinnedToCore(
            p == Panel::Channel ? channelTaskFn : snifferTaskFn, "tool-panel", 4096, nullptr, 1,
            &engineTask, 1
        );
        if (!engineTask) {
            engineRun = false;
            stopWifiPromiscuous();
            enginePanel = Panel::None;
            err = "engine task create failed";
            return false;
        }
        return true;
    }
    if (p == Panel::Ble) {
        {
            Lock lock;
            bleDevs.clear();
        }
        // Single radio: the gate takes WiFi down first, then checks memory.
        bool ok = radioHasMemForBle();
        if (!ok) err = radioBleLowMemMsg();
        else ok = startPanelBle(err);
        if (!ok) {
            engineRun = false;
            enginePanel = Panel::None;
        }
        return ok;
    }
    if (p == Panel::Signal) {
        {
            Lock lock;
            bleDevs.clear();
            sigAps.clear();
            sigPins.clear();   // fresh panel: client re-sends locks on first stream tick
        }
        const bool ok = startSignalRadios(err);
        if (!ok) enginePanel = Panel::None;
        return ok;
    }
#ifdef TOOL_WIFITE
    if (p == Panel::Wifite) {
        // Reap any job a previous teardown had to park before re-prepping the radio:
        // it frees + restores once finished. If it's still winding down, refuse
        // cleanly rather than collide with its still-held platform lease.
        if (!wfReapZombie()) {
            engineRun = false;
            enginePanel = Panel::None;
            err = "previous WiFite session still stopping, retry";
            return false;
        }
        {
            Lock lock;
            wfTargets.clear();
            wfLog.clear();
            wfResult = "";
            wfError = "";
            wfHasSel = false;
            wfScanning = true;      // optimistic: first loop kicks off the scan
            wfBusy = false;
            wfStopping = false;
            wfModeName = "scan";
            wfReq = WfReq::Rescan;  // first loop kicks off the scan
            memset(wfReqPin, 0, sizeof(wfReqPin));
        }
        if (!wf_platform_prepare()) {
            engineRun = false;
            enginePanel = Panel::None;
            err = "wifi init failed (wifite)";
            return false;
        }
        xTaskCreatePinnedToCore(wifiteTaskFn, "tool-wifite", 8192, nullptr, 1, &engineTask, 1);
        if (!engineTask) {
            wf_platform_restore();
            engineRun = false;
            enginePanel = Panel::None;
            err = "engine task create failed";
            return false;
        }
        return true;
    }
#endif
    engineRun = false;
    enginePanel = Panel::None;
    err = "not a direct engine panel";
    return false;
}

void stopEngine() {
    if (enginePanel == Panel::None) return;
    Panel p = enginePanel;
    engineRun = false;
    // Wifite's forced teardown cancels + drains up to ~6 s before it frees (or parks
    // a zombie); wait past that so the task is truly gone before a later startEngine.
    int maxWait = (p == Panel::Wifite) ? 700 : 100;
    if (p == Panel::Signal) stopSignalRadios();
    for (int i = 0; i < maxWait && engineTask; i++) vTaskDelay(pdMS_TO_TICKS(10));
    if (p == Panel::Channel || p == Panel::Sniffer) stopWifiPromiscuous();
    if (p == Panel::Ble) {
        stopPanelBle();
        Lock lock;
        bleDevs.clear();
    }
    if (p == Panel::Signal) {
        Lock lock;
        bleDevs.clear();
        sigAps.clear();
        sigPins.clear();
    }
#ifdef TOOL_WIFITE
    if (p == Panel::Wifite) {
        // The engine task cancels+frees the job and calls wf_platform_restore()
        // on exit (engineRun=false, already waited for above); drop page state.
        Lock lock;
        wfTargets.clear();
        wfLog.clear();
        wfResult = "";
        wfError = "";
        wfHasSel = false;
        wfScanning = false;
        wfBusy = false;
        wfStopping = false;
        wfModeName = "idle";
    }
#endif
    enginePanel = Panel::None;
}

// EvilPortal Esc opens an Exit/View/Resume menu rather than exiting;
// drive it to "Exit Portal" via the menu snapshot.
void evilExitSequence() {
    for (int attempt = 0; attempt < 2; attempt++) {
        singlePress(EscPress);
        uint32_t t0 = millis();
        while (millis() - t0 < 1500) {
            MenuSnapshot snap = menuSnapshotGet();
            if (snap.active && !snap.labels.empty() && snap.labels[0] == "Exit Portal") {
                forceMenuOption = 0;
                return;
            }
            // Portal loop resumed (Esc closed a menu we didn't see):
            // feed fresh + no menu = still in portal, retry Esc.
            if (!snap.active && fresh(evilLastMs, 5000) && millis() - t0 > 600) break;
            vTaskDelay(pdMS_TO_TICKS(25));
        }
    }
}

// Stop the armed panel. injectEsc only for explicit `tool stop`:
// menu-select stops happen while dispatching another tool, where an
// Esc would interfere with it (and a flowing sdr/evilportal has no
// active menu to dispatch from anyway).
void stopPanelInternal(bool injectEsc) {
    Panel p;
    {
        Lock lock;
        p = panel;
        panel = Panel::None;
    }
    if (p == Panel::None) return;
    if (enginePanel == p) stopEngine();
    if (!injectEsc) return;
    if (p == Panel::Sdr && fresh(sdrLastMs, 2000)) singlePress(EscPress);
    if (p == Panel::EvilPortal && fresh(evilLastMs, 15000)) evilExitSequence();
    // Karma can't be Esc'd out (Esc opens its in-tool menu); ask its loop to exit.
    if (p == Panel::Karma) karmaStopReq = true;
}

// ---------------------------------------------------------------- events
String intArrayJson(const int *vals, int n) {
    String j = "[";
    for (int i = 0; i < n; i++) {
        if (i) j += ",";
        j += String(vals[i]);
    }
    return j + "]";
}

String toolEventJson() {
    Panel p;
    {
        Lock lock;
        p = panel;
        if (p == Panel::None || !runningLocked()) return "";
    }
    String j = "{\"ev\":\"tool\",\"tool\":";
    j += jsonStr(panelName(p));
    j += ",\"running\":true";
    if (p == Panel::Sdr) {
        uint8_t bins[128];
        float freq;
        {
            Lock lock;
            memcpy(bins, sdrBins, sizeof(bins));
            freq = sdrFreqMHz;
        }
        j += ",\"freqMHz\":";
        j += (fabsf(freq - roundf(freq)) < 0.001f) ? String((int)roundf(freq)) : String(freq, 3);
        int vals[128];
        for (int i = 0; i < 128; i++) vals[i] = bins[i];
        j += ",\"bins\":" + intArrayJson(vals, 128);
    } else if (p == Panel::Channel) {
        int load[11], peak[11], rssi[11];
        {
            Lock lock;
            for (int i = 0; i < 11; i++) {
                load[i] = chLoad[i];
                peak[i] = chPeak[i];
                rssi[i] = chRssi[i];
            }
        }
        j += ",\"ch\":" + String((int)chCurrent);
        j += ",\"load\":" + intArrayJson(load, 11);
        j += ",\"peak\":" + intArrayJson(peak, 11);
        j += ",\"rssi\":" + intArrayJson(rssi, 11);
    } else if (p == Panel::Sniffer) {
        static const char *modes[] = {"full", "handshakes", "deauth"};
        j += ",\"packets\":" + String((unsigned)snPackets);
        j += ",\"eapol\":" + String((unsigned)snEapol);
        j += ",\"handshakes\":" + String((unsigned)snHandshakes);
        j += ",\"channel\":" + String((int)snChannel);
        j += ",\"mode\":" + jsonStr(modes[snMode < 3 ? snMode : 0]);
        j += ",\"beacons\":" + String((unsigned)snBeacons);
        j += ",\"deauth\":" + String((unsigned)snDeauth);
    } else if (p == Panel::EvilPortal) {
        String ssid;
        int clients, victims;
        std::vector<ToolCred> creds;
        {
            Lock lock;
            ssid = evilSsid;
            clients = evilClients;
            victims = evilVictims;
            creds = evilCreds;
        }
        j += ",\"ssid\":" + jsonStr(ssid);
        j += ",\"clients\":" + String(clients);
        j += ",\"victims\":" + String(victims);
        j += ",\"creds\":[";
        for (size_t i = 0; i < creds.size(); i++) {
            if (i) j += ",";
            j += "{\"ssid\":" + jsonStr(creds[i].ssid) +
                 ",\"password\":" + jsonStr(creds[i].password) + "}";
        }
        j += "]";
    } else if (p == Panel::Ble) {
        struct Row {
            uint64_t mac;
            BleDev dev;
        };
        RowVec<Row> rows;
        j.reserve(8192); // over 4 KiB goes to PSRAM
        {
            Lock lock;
            uint32_t now = millis();
            for (auto &kv : bleDevs) {
                if (now - kv.second.lastMs > 15000) continue; // stale
                rows.push_back({kv.first, kv.second});
            }
        }
        std::sort(rows.begin(), rows.end(), [](const Row &a, const Row &b) {
            return a.dev.rssi > b.dev.rssi;
        });
        if (rows.size() > 40) rows.resize(40);
        j += ",\"devices\":[";
        for (size_t i = 0; i < rows.size(); i++) {
            if (i) j += ",";
            char mac[18];
            uint64_t m = rows[i].mac;
            snprintf(
                mac, sizeof(mac), "%02X:%02X:%02X:%02X:%02X:%02X", (unsigned)(m >> 40) & 0xFF,
                (unsigned)(m >> 32) & 0xFF, (unsigned)(m >> 24) & 0xFF, (unsigned)(m >> 16) & 0xFF,
                (unsigned)(m >> 8) & 0xFF, (unsigned)m & 0xFF
            );
            j += "{\"name\":" + jsonStr(rows[i].dev.name) + ",\"mac\":" + jsonStr(mac) +
                 ",\"rssi\":" + String(rows[i].dev.rssi) + "}";
        }
        j += "]";
    } else if (p == Panel::Signal) {
        struct WRow { uint64_t mac; SigAp ap; uint32_t age; };
        struct BRow { uint64_t mac; BleDev dev; uint32_t age; };
        RowVec<WRow> wrows;
        RowVec<BRow> brows;
        j.reserve(8192); // over 4 KiB goes to PSRAM
        std::set<uint64_t> pins;
        bool scanning;
        {
            Lock lock;
            uint32_t now = millis();
            scanning = sigScanning;
            pins = sigPins;
            for (auto &kv : sigAps) {
                if (now - kv.second.lastMs > 20000) continue;
                wrows.push_back({kv.first, kv.second, now - kv.second.lastMs});
            }
            for (auto &kv : bleDevs) {
                if (now - kv.second.lastMs > 15000) continue;
                brows.push_back({kv.first, kv.second, now - kv.second.lastMs});
            }
        }
        std::sort(wrows.begin(), wrows.end(), [](const WRow &a, const WRow &b) {
            return a.ap.rssi > b.ap.rssi;
        });
        std::sort(brows.begin(), brows.end(), [](const BRow &a, const BRow &b) {
            return a.dev.rssi > b.dev.rssi;
        });
        // Keep the strongest 20, but always keep locked (pinned) signals too, so a
        // weak locked signal still streams and its chart line never gaps.
        if (wrows.size() > 20) {
            RowVec<WRow> kept(wrows.begin(), wrows.begin() + 20);
            for (size_t i = 20; i < wrows.size(); i++)
                if (pins.count(wrows[i].mac)) kept.push_back(wrows[i]);
            wrows.swap(kept);
        }
        if (brows.size() > 20) {
            RowVec<BRow> kept(brows.begin(), brows.begin() + 20);
            for (size_t i = 20; i < brows.size(); i++)
                if (pins.count(brows[i].mac)) kept.push_back(brows[i]);
            brows.swap(kept);
        }
        j += ",\"scanning\":" + String(scanning ? "true" : "false");
        j += ",\"radio\":" + radioVerdictJson("signal");
        j += ",\"wifi\":[";
        for (size_t i = 0; i < wrows.size(); i++) {
            if (i) j += ",";
            char mac[18];
            uint64_t m = wrows[i].mac;
            snprintf(
                mac, sizeof(mac), "%02X:%02X:%02X:%02X:%02X:%02X", (unsigned)(m >> 40) & 0xFF,
                (unsigned)(m >> 32) & 0xFF, (unsigned)(m >> 24) & 0xFF, (unsigned)(m >> 16) & 0xFF,
                (unsigned)(m >> 8) & 0xFF, (unsigned)m & 0xFF
            );
            j += "{\"mac\":" + jsonStr(mac) + ",\"ssid\":" + jsonStr(wrows[i].ap.ssid) +
                 ",\"ch\":" + String(wrows[i].ap.ch) + ",\"rssi\":" + String(wrows[i].ap.rssi) +
                 ",\"age\":" + String((unsigned)wrows[i].age) + "}";
        }
        j += "],\"ble\":[";
        for (size_t i = 0; i < brows.size(); i++) {
            if (i) j += ",";
            char mac[18];
            uint64_t m = brows[i].mac;
            snprintf(
                mac, sizeof(mac), "%02X:%02X:%02X:%02X:%02X:%02X", (unsigned)(m >> 40) & 0xFF,
                (unsigned)(m >> 32) & 0xFF, (unsigned)(m >> 24) & 0xFF, (unsigned)(m >> 16) & 0xFF,
                (unsigned)(m >> 8) & 0xFF, (unsigned)m & 0xFF
            );
            j += "{\"mac\":" + jsonStr(mac) + ",\"name\":" + jsonStr(brows[i].dev.name) +
                 ",\"rssi\":" + String(brows[i].dev.rssi) + ",\"age\":" + String((unsigned)brows[i].age) +
                 "}";
        }
        j += "]";
    } else if (p == Panel::Karma) {
        KarmaStats s;
        {
            Lock lock;
            s = karmaStats;
        }
        j += ",\"mode\":" + jsonStr(s.mode);
        j += ",\"paused\":" + String(s.paused ? "true" : "false");
        j += ",\"channel\":" + String(s.channel);
        j += ",\"autoHop\":" + String(s.autoHop ? "true" : "false");
        j += ",\"hopMs\":" + String(s.hopIntervalMs);
        j += ",\"bssid\":" + jsonStr(s.bssid);
        j += ",\"tmpl\":" + jsonStr(s.tmpl);
        j += ",\"probes\":" + String((unsigned)s.probes);
        j += ",\"clients\":" + String((unsigned)s.clients);
        j += ",\"networks\":" + String((unsigned)s.networks);
        j += ",\"pending\":" + String((unsigned)s.pending);
        j += ",\"queue\":" + String((unsigned)s.queue);
        j += ",\"beacons\":" + String((unsigned)s.beacons);
        j += ",\"karma\":" + String((unsigned)s.karmaResponses);
        j += ",\"clones\":" + String((unsigned)s.clones);
        j += ",\"portals\":" + String((unsigned)s.portalsLaunched);
        j += ",\"activePortals\":" + String((unsigned)s.activePortals);
        j += ",\"handshakes\":" + String((unsigned)s.handshakes);
        j += ",\"pmkid\":" + String((unsigned)s.pmkid);
    }
#ifdef TOOL_WIFITE
    else if (p == Panel::Wifite) {
        std::vector<WfTarget> tgts;
        std::vector<String> logs;
        String result, error;
        const char *modeName;
        int sel = -1;
        bool scanning, busy, stopping;
        {
            Lock lock;
            tgts = wfTargets;
            for (auto &l : wfLog) logs.push_back(l);
            result = wfResult;
            error = wfError;
            scanning = wfScanning;
            busy = wfBusy;
            stopping = wfStopping;
            modeName = wfModeName;
            // Derive the selected index from the stored BSSID so it tracks the
            // row through reorders (append/upsert during scan).
            if (wfHasSel)
                for (size_t i = 0; i < tgts.size(); i++)
                    if (memcmp(tgts[i].bssid, wfSelMac, 6) == 0) { sel = (int)i; break; }
        }
        // Pre-size once: a full 64-target table is ~8 KB. Reserving up front keeps
        // the per-emit String from reallocating row-by-row during a scan (RC-MEM:
        // less heap churn/fragmentation on the busiest path).
        j.reserve(j.length() + 256 + (unsigned)tgts.size() * 112);
        j += ",\"mode\":" + jsonStr(modeName);
        j += ",\"scanning\":" + String(scanning ? "true" : "false");
        j += ",\"busy\":" + String(busy ? "true" : "false");
        j += ",\"stopping\":" + String(stopping ? "true" : "false");
        j += ",\"sel\":" + String(sel);
        j += ",\"result\":" + jsonStr(result);
        j += ",\"error\":" + jsonStr(error);
        j += ",\"targets\":[";
        for (size_t i = 0; i < tgts.size(); i++) {
            if (i) j += ",";
            const WfTarget &t = tgts[i];
            char mac[18];
            snprintf(
                mac, sizeof(mac), "%02X:%02X:%02X:%02X:%02X:%02X", t.bssid[0], t.bssid[1], t.bssid[2],
                t.bssid[3], t.bssid[4], t.bssid[5]
            );
            j += "{\"mac\":" + jsonStr(mac);
            j += ",\"ssid\":" + jsonStr(t.ssid[0] ? String(t.ssid) : String("<hidden>"));
            j += ",\"ch\":" + String((int)t.channel);
            j += ",\"rssi\":" + String((int)t.rssi);
            j += ",\"wps\":" + String(t.wps ? "true" : "false");
            j += ",\"locked\":" + String((int)t.locked);
            j += ",\"cli\":" + String((unsigned)t.clients);
            if (t.manufacturer[0]) j += ",\"manuf\":" + jsonStr(t.manufacturer);
            if (t.model[0]) j += ",\"model\":" + jsonStr(t.model);
            j += "}";
        }
        j += "]";
        j += ",\"log\":[";
        for (size_t i = 0; i < logs.size(); i++) {
            if (i) j += ",";
            j += jsonStr(logs[i]);
        }
        j += "]";
    }
#endif
    return j + "}";
}

void streamTaskFn(void *) {
    uint32_t lastScreen = 0;
    uint32_t lastTool = 0;
    while (true) {
        bool on;
        Panel p;
        {
            Lock lock;
            on = screenOn;
            p = panel;
        }
        if (!on && p == Panel::None) { // guard overhead when idle
            vTaskDelay(pdMS_TO_TICKS(250));
            continue;
        }
        uint32_t now = millis();
        if (on && now - lastScreen >= 250) { // <=4 Hz, changed frames only
            lastScreen = now;
            String data;
            uint32_t seq;
            int w, h;
            bool changed;
            {
                Lock lock;
                changed = captureScreen(data, seq, w, h);
            }
            if (changed) {
                serialJsonPrintln(
                    "{\"ev\":\"screen\",\"seq\":" + String(seq) + ",\"w\":" + String(w) +
                    ",\"h\":" + String(h) + ",\"data\":\"" + data + "\"}"
                );
            }
        }
        if (p != Panel::None) {
            uint32_t interval = (p == Panel::Sdr) ? 200 : 500; // 5 Hz / 2 Hz
            if (now - lastTool >= interval) {
                String ev = toolEventJson();
                if (ev.length()) {
                    lastTool = now;
                    serialJsonPrintln(ev);
                } else {
                    lastTool = now - interval + 50; // recheck soon: data may start flowing
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

void ensureStreamTask() {
    if (streamTask) return;
    // Lives until reboot. From internal RAM its stack lands in the middle of the block
    // BLE needs (HW-measured: 31,732 -> 26,612, below BLE's 28 KiB), so once Signal had
    // run, every BLE start was refused. It never touches flash, so PSRAM is safe.
    if (psramFound() && xTaskCreatePinnedToCoreWithCaps(
                            streamTaskFn, "tool-stream", 8192, nullptr, 1, &streamTask, 1,
                            MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
                        ) == pdPASS)
        return;
    xTaskCreatePinnedToCore(streamTaskFn, "tool-stream", 8192, nullptr, 1, &streamTask, 1);
}

bool parseIntStrict(const String &v, long lo, long hi, long &out) {
    if (!v.length()) return false;
    char *end = nullptr;
    out = strtol(v.c_str(), &end, 10);
    return end && *end == 0 && out >= lo && out <= hi;
}

} // namespace

// ---------------------------------------------------------------- public
bool screenStreamSet(bool on) {
    if (on) {
        Lock lock;
        if (!ensureScreenBuf()) return false;
        if (!screenOn) {
            loggingWasOn = tft.getLogging();
            haveFrame = false; // emit a frame immediately on (re)connect
        }
        ensureLogging();
        screenOn = true;
        ensureStreamTask();
        return true;
    }
    bool restoreOff;
    {
        Lock lock;
        screenOn = false;
        restoreOff = !loggingWasOn && !isWebUIActive;
    }
    // Restore the pre-stream logging state; on the headless build
    // logging is on from boot, so this normally leaves it on.
    if (restoreOff) tft.setLogging(false);
    return true;
}

bool screenStreamGet() {
    Lock lock;
    return screenOn;
}

String screenGetJson() {
    String data;
    uint32_t seq;
    int w, h;
    {
        Lock lock;
        captureScreen(data, seq, w, h);
    }
    return "{\"ok\":true,\"cmd\":\"screen.get\",\"seq\":" + String(seq) + ",\"w\":" + String(w) +
           ",\"h\":" + String(h) + ",\"data\":\"" + data + "\"}";
}

bool toolPanelStart(
    const String &nameIn, String &err, String &hint, bool &runningOut, const String &pick
) {
    String name = nameIn;
    name.trim();
    name.toLowerCase();
    Panel want = Panel::None;
    if (name == "sdr") want = Panel::Sdr;
    else if (name == "channel") want = Panel::Channel;
    else if (name == "sniffer") want = Panel::Sniffer;
    else if (name == "evilportal") want = Panel::EvilPortal;
    else if (name == "ble") want = Panel::Ble;
    else if (name == "signal") want = Panel::Signal;
    else if (name == "karma") want = Panel::Karma;
#ifdef TOOL_WIFITE
    else if (name == "wifite") want = Panel::Wifite;
#endif
    else {
        err = "tool start sdr|channel|sniffer|evilportal|ble|signal|wifite|karma";
        return false;
    }
    err = "";
    hint = "";
    OpLock op;
#if !defined(LITE_VERSION)
    crackStop(); // the panel takes the radio from a running capture
#endif
    {
        Lock lock;
        if (panel == want) { // idempotent re-arm
            runningOut = runningLocked();
            if (want == Panel::Sdr && !runningOut) hint = "launch SDR > Spectrum";
            if (want == Panel::EvilPortal && !runningOut) hint = "launch Evil Portal";
            return true;
        }
    }
    bool direct = want == Panel::Channel || want == Panel::Sniffer || want == Panel::Ble ||
                  want == Panel::Signal || want == Panel::Wifite;
    if (direct) {
        MenuSnapshot snap = menuSnapshotGet();
        if (!snap.active && snap.runningLabel.length() && snap.runningLabel != "Detector") {
            err = "menu tool running: " + snap.runningLabel + " (back/home first)";
            return false;
        }
    }
    stopPanelInternal(false); // switching panels stops the previous one
    if (DetectorEngine::instance().running()) DetectorEngine::instance().stop();
    if (want == Panel::Signal && (pick == "wifi" || pick == "ble")) sigPickWifi = pick == "wifi";
    if (direct && !startEngine(want, err)) return false;
    {
        Lock lock;
        panel = want;
        runningOut = runningLocked();
    }
    ensureStreamTask();
    if (want == Panel::Sdr && !runningOut) hint = "launch SDR > Spectrum";
    if (want == Panel::EvilPortal && !runningOut) hint = "launch Evil Portal";
    if (want == Panel::Karma) {
        karmaStopReq = false; // fresh arm: clear any stale stop request
        karmaChannelReq = karmaHopReq = karmaPauseReq = -1; // and any stale Options requests
        if (!runningOut) hint = "launch Karma Attack";
    }
    return true;
}

void toolPanelStop() {
    OpLock op;
    stopPanelInternal(true);
}

bool toolPanelSet(const String &keyIn, const String &valueIn, String &err) {
    String key = keyIn;
    String value = valueIn;
    key.trim();
    key.toLowerCase();
    value.trim();
    Panel p;
    {
        Lock lock;
        p = panel;
    }
    err = "";
    long n;
    switch (p) {
        case Panel::None: err = "no tool panel active"; return false;
        case Panel::Sdr:
            if (key == "freq_up" || (key == "freq" && value == "up")) singlePress(NextPress);
            else if (key == "freq_down" || (key == "freq" && value == "down"))
                singlePress(PrevPress);
            else {
                err = "sdr set freq_up|freq_down";
                return false;
            }
            return true;
        case Panel::Channel:
            if (key == "dwell" && parseIntStrict(value, 100, 1000, n)) {
                chDwellMs = (uint16_t)n;
                return true;
            }
            if (key == "clear") {
                Lock lock;
                memset(chLoad, 0, sizeof(chLoad));
                memset(chPeak, 0, sizeof(chPeak));
                memset(chRssi, 0, sizeof(chRssi));
                return true;
            }
            err = "channel set dwell <100..1000>|clear";
            return false;
        case Panel::Sniffer: {
            String v = value;
            v.toLowerCase();
            if (key == "mode" && (v == "full" || v == "handshakes" || v == "deauth")) {
                snMode = v == "full" ? 0 : v == "handshakes" ? 1 : 2;
                return true;
            }
            if (key == "channel" && parseIntStrict(value, 0, 13, n)) {
                snFixedCh = (uint8_t)n; // 0 = hop
                return true;
            }
            if (key == "clear") {
                snPackets = snEapol = snHandshakes = snBeacons = snDeauth = 0;
                portENTER_CRITICAL(&hsMux);
                memset(hsTrack, 0, sizeof(hsTrack));
                portEXIT_CRITICAL(&hsMux);
                return true;
            }
            err = "sniffer set mode <full|handshakes|deauth>|channel <0..13>|clear";
            return false;
        }
        case Panel::Ble:
            if (key == "clear") {
                Lock lock;
                bleDevs.clear();
                return true;
            }
            err = "ble set clear";
            return false;
        case Panel::EvilPortal:
            err = "evilportal panel has no settable keys";
            return false;
        case Panel::Signal:
            // Accept the panel-prefixed "signal clear" too, for older page builds.
            if (key == "clear" || (key == "signal" && value == "clear")) {
                Lock lock;
                bleDevs.clear();
                sigAps.clear();
                return true;
            }
            if (key == "pins") {
                Lock lock;
                sigPins.clear();
                int start = 0;
                while (start <= (int)value.length()) {
                    int comma = value.indexOf(',', start);
                    String tok = (comma < 0) ? value.substring(start) : value.substring(start, comma);
                    tok.trim();
                    uint64_t k;
                    if (macStrToKey(tok, k)) sigPins.insert(k);
                    if (comma < 0) break;
                    start = comma + 1;
                }
                return true;
            }
            if (key == "radio") {
                if (value == "wifi" || value == "ble") return pickSignalRadio(value == "wifi", err);
                err = "signal set radio wifi|ble";
                return false;
            }
            err = "signal set clear|pins <csv>|radio <wifi|ble>";
            return false;
#ifdef TOOL_WIFITE
        case Panel::Wifite: {
            if (key == "select") {
                // Select by BSSID (preferred: survives mid-scan reorder) or by
                // index (mapped to its BSSID at this instant).
                Lock lock;
                uint8_t mac[6];
                if (wfParseMac(value, mac)) {
                    for (auto &e : wfTargets)
                        if (memcmp(e.bssid, mac, 6) == 0) {
                            memcpy(wfSelMac, mac, 6);
                            wfHasSel = true;
                            return true;
                        }
                    err = "no such target";
                    return false;
                }
                long idx;
                if (parseIntStrict(value, 0, WF_TARGET_MAX - 1, idx) && idx < (long)wfTargets.size()) {
                    memcpy(wfSelMac, wfTargets[idx].bssid, 6);
                    wfHasSel = true;
                    return true;
                }
                err = "select <mac|index>";
                return false;
            }
            if (key == "attack") {
                WifiteMode m;
                if (value == "auto") m = WifiteAuto;
                else if (value == "pixie") m = WifitePixie;
                else if (value == "pixiefull") m = WifitePixieFull;
                else if (value == "bruteforce") m = WifiteBruteforce;
                else if (value == "verifypin") m = WifiteVerifyPin;
                else { err = "attack auto|pixie|pixiefull|bruteforce|verifypin"; return false; }
                Lock lock;
                if (!wfHasSel) { err = "select a target first"; return false; }
                wfReqMode = m;
                if (m != WifiteVerifyPin) memset(wfReqPin, 0, sizeof(wfReqPin));
                wfReq = WfReq::Attack;
                return true;
            }
            if (key == "pin") {
                if (value.length() != 8) { err = "pin must be 8 digits"; return false; }
                for (size_t i = 0; i < 8; i++)
                    if (value[i] < '0' || value[i] > '9') { err = "pin must be 8 digits"; return false; }
                Lock lock;
                if (!wfHasSel) { err = "select a target first"; return false; }
                strncpy(wfReqPin, value.c_str(), 8);
                wfReqPin[8] = 0;
                wfReqMode = WifiteVerifyPin;
                wfReq = WfReq::Attack;
                return true;
            }
            if (key == "rescan" || key == "scan") {
                Lock lock;
                wfReq = WfReq::Rescan;
                return true;
            }
            if (key == "stop" || key == "stop_attack") {
                Lock lock;
                wfReq = WfReq::Stop;
                return true;
            }
            if (key == "clear") {
                Lock lock;
                wfTargets.clear();
                wfLog.clear();
                wfResult = "";
                wfError = "";
                wfHasSel = false;
                return true;
            }
            err = "wifite set select <mac>|attack <mode>|pin <d>|rescan|stop|clear";
            return false;
        }
#else
        case Panel::Wifite:
            err = "wifite unavailable on this build";
            return false;
#endif
        case Panel::Karma: {
            String v = value;
            v.toLowerCase();
            if (key == "hop" && (v == "auto" || v == "manual")) {
                karmaHopReq = (v == "auto") ? 1 : 0;
                return true;
            }
            if (key == "channel" && parseIntStrict(value, 1, 13, n)) {
                karmaChannelReq = (int)n;
                return true;
            }
            if (key == "pause" && (v == "on" || v == "off")) {
                karmaPauseReq = (v == "on") ? 1 : 0;
                return true;
            }
            err = "karma set hop <auto|manual>|channel <1..13>|pause <on|off>";
            return false;
        }
    }
    err = "unknown key";
    return false;
}

String toolStatusJson() {
    MenuSnapshot snap = menuSnapshotGet();
    String tool;
    bool running;
    {
        Lock lock;
        tool = panelName(panel);
        running = runningLocked();
    }
    return "{\"ok\":true,\"cmd\":\"tool.status\",\"tool\":" + jsonStr(tool) +
           ",\"running\":" + String(running ? "true" : "false") +
           ",\"detector\":" + String(DetectorEngine::instance().running() ? "true" : "false") +
           ",\"menuRunning\":" + jsonStr(snap.active ? String("") : snap.runningLabel) + "}";
}

String toolPanelName() {
    Lock lock;
    return panelName(panel);
}

bool toolPanelRunning() {
    Lock lock;
    return runningLocked();
}

bool toolPanelArmed() {
    Lock lock;
    return panel != Panel::None;
}

void toolPanelOnMenuSelect(const String &label) {
    Panel p;
    {
        Lock lock;
        p = panel;
    }
    if (p == Panel::None) return;
    if (label == "Main Menu" || label == "Back") return; // navigation
    // Karma owns its own lifecycle: its template picker and in-tool options
    // run as menus that dispatch labels through here, but none of them should
    // disarm the dashboard panel -- only `tool stop`/freshness ends it.
    if (p == Panel::Karma) return;
    if (p == Panel::Sdr &&
        (label == "SDR" || label == "Spectrum" || label.startsWith("CH ") ||
         label.startsWith("Freq:")))
        return; // on the way into the armed tool
    if (p == Panel::EvilPortal &&
        (label == "Evil Portal" || label == "Default" || label == "Custom Html" ||
         label == "Custom Wifi" || label == "172.0.0.1" || label == "192.168.4.1" ||
         label == "Exit Portal" || label == "View Creds" || label == "Resume"))
        return;
    OpLock op;
    // Re-check under the op lock: a concurrent tool start may have
    // swapped panels since the label was read.
    {
        Lock lock;
        if (panel != p) return;
    }
    stopPanelInternal(false);
}

void toolPublishSdr(float freqMHz, const uint8_t bins[128]) {
    Lock lock;
    sdrFreqMHz = freqMHz;
    memcpy(sdrBins, bins, 128);
    sdrLastMs = millis();
}

void toolPublishSdrEnded() {
    Lock lock;
    sdrLastMs = 0;
}

void toolPublishEvilPortal(
    const String &ssid, int clients, int victims, const std::vector<ToolCred> &creds
) {
    Lock lock;
    evilSsid = ssid;
    evilClients = clients;
    evilVictims = victims;
    evilCreds = creds;
    if (evilCreds.size() > 50) evilCreds.erase(evilCreds.begin(), evilCreds.end() - 50);
    evilLastMs = millis();
}

void toolPublishKarma(const KarmaStats &s) {
    Lock lock;
    karmaStats = s;
    karmaLastMs = millis();
}

bool toolKarmaStopRequested() { return karmaStopReq; }
// Take-and-clear accessors for the Karma loop (slice 1b). Each returns the pending
// request value and resets it, so a request is applied exactly once.
int toolKarmaTakeChannelReq() { int v = karmaChannelReq; karmaChannelReq = -1; return v; }
int toolKarmaTakeHopReq() { int v = karmaHopReq; karmaHopReq = -1; return v; }
int toolKarmaTakePauseReq() { int v = karmaPauseReq; karmaPauseReq = -1; return v; }

void toolPublishKarmaEnded() {
    // Karma's lifecycle is its loop: when the loop ends (clean exit, or an early
    // abort before it ever published), disarm the panel so it stops gating the
    // detector and can't strand a stale panel. The page is told of a normal exit
    // by the `tool stop` reply; a self-exit path would need a stop frame (slice 1b).
    Lock lock;
    karmaLastMs = 0;
    karmaStopReq = false;
    karmaChannelReq = karmaHopReq = karmaPauseReq = -1;
    if (panel == Panel::Karma) panel = Panel::None;
}

void toolPublishEvilPortalEnded() {
    Lock lock;
    evilLastMs = 0;
}
