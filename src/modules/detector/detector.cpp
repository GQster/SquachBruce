// Detector engine: fresh implementation for Bruce around SquachWatch's
// signature tables (signatures.cpp). Matching precedence mirrors
// SquachWatch-CYD's detection.cpp where practical; its UI/dex/blackbox/
// wardrive machinery is deliberately not ported.
//
// Radio policy: the detector owns WiFi+BLE while running. The phone link is
// USB CDC, never the radio, so WiFi channel-hops freely. Starting the
// detector stops the WebUI/AP if they were up.
#include "detector.h"
#include "remote_id.h"
#include "signatures.h"

#include "core/display.h"
#include "core/mykeyboard.h"
#include "core/radio_mem.h"
#include "core/wifi/webInterface.h"
#include "core/wifi/wifi_common.h"
#include "modules/ble/ble_common.h"

#include <NimBLEAdvertisedDevice.h>
#include <NimBLEDevice.h>
#include <NimBLEScan.h>
#include <algorithm>
#include <esp32-hal-psram.h>
#include <esp_heap_caps.h>
#include <esp_wifi.h>
#include <freertos/FreeRTOS.h>
#include <freertos/idf_additions.h>
#include <freertos/queue.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#include <globals.h>
#include <nvs_flash.h>
#include <string.h>

namespace {

constexpr size_t MAX_DETECTIONS = 128;
constexpr uint32_t EXPIRY_MS = 60000;
constexpr uint32_t DWELL_MS = 250;
constexpr uint8_t CHANNELS[] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13};

// One WiFi observation, queued out of the promiscuous RX callback.
struct WifiObs {
    uint8_t mac[6];
    int8_t rssi;
    uint8_t channel;
    uint8_t kind; // 0=MAC only, 1=beacon, 2=deauth/disassoc, 3=pwnagotchi beacon
    bool flag;    // beacon: encrypted; deauth: broadcast destination
    char ssid[33];
    RemoteIdInfo rid; // decoded Remote ID (beacon/NAN), if any
};

QueueHandle_t wifiQ = nullptr;
QueueHandle_t bleQ = nullptr; // Detection, matched in the NimBLE callback

// FreeRTOS objects always come from internal RAM (heap_idf.c), and these two
// queues live for the whole session (~21 KiB together), permanently eating the
// DMA-capable pool that BLE tools later need. WithCaps puts them in PSRAM.
QueueHandle_t createQueue(size_t len, size_t item) {
    if (!psramFound()) return xQueueCreate(len, item);
    QueueHandle_t q = xQueueCreateWithCaps(len, item, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    return q ? q : xQueueCreate(len, item);
}

SemaphoreHandle_t storeMx = nullptr;
std::vector<Detection> store;
TaskHandle_t detectorTask = nullptr;
volatile bool taskRun = false;
volatile bool taskExited = false;
bool detectorTaskPsram = false; // stack came from xTaskCreatePinnedToCoreWithCaps
bool wifiUp = false;            // esp_wifi driver initialized by startWifi()
bool bleUp = false;             // NimBLE host initialized by startBle()
uint8_t fixedChannel = 6;

// Hunt state shared with callbacks.
volatile bool huntSeen = false;
volatile int8_t huntRssi = -127;
volatile uint32_t huntSeenMs = 0;

struct StoreLock {
    StoreLock() {
        if (storeMx) xSemaphoreTakeRecursive(storeMx, portMAX_DELAY);
    }
    ~StoreLock() {
        if (storeMx) xSemaphoreGiveRecursive(storeMx);
    }
};

void noteHunt(const uint8_t mac[6], int8_t rssi) {
    DetectorEngine &e = DetectorEngine::instance();
    if (!e.hunting()) return;
    // _huntMac is only written by hunt() from UI/serial context; a torn read
    // here costs at most one missed RSSI sample.
    if (memcmp(mac, e.huntMac(), 6) == 0) {
        huntSeen = true;
        huntRssi = rssi;
        huntSeenMs = millis();
    }
}

void fireEvent(DetectorEvent ev, const Detection &d) {
    DetectorEngine &e = DetectorEngine::instance();
    if (d.conf >= e.minConfidence()) e.emit(ev, d);
}

// Insert or refresh a detection. Runs on the detector task.
// Opt-in categories (networks/computers) are evicted before real surveillance
// detections when the store is full, so a busy RF area can't crowd them out.
static inline bool isExtraType(DetectionType t) {
    return t == DetectionType::NETWORK || t == DetectionType::COMPUTER;
}

void upsert(Detection det) {
    noteHunt(det.mac, det.rssi);
    if (det.type == DetectionType::UNKNOWN) return;
    bool isNew = false, upgraded = false, ridUpdate = false;
    Detection snapshot;
    {
        StoreLock lock;
        auto it = std::find_if(store.begin(), store.end(), [&](const Detection &d) {
            if (d.type != det.type) return false;
            // Drones dedupe by Remote ID serial when known: BLE/WiFi
            // addresses rotate, the UAS ID does not.
            if (det.type == DetectionType::DRONE && det.rid.hasBasic && det.rid.uasId[0] &&
                d.rid.hasBasic && strcmp(d.rid.uasId, det.rid.uasId) == 0)
                return true;
            return memcmp(d.mac, det.mac, 6) == 0;
        });
        if (it == store.end()) {
            if (store.size() >= MAX_DETECTIONS) {
                // Evict the stalest entry, preferring LOW confidence.
                auto victim = std::min_element(
                    store.begin(), store.end(), [](const Detection &a, const Detection &b) {
                        bool ax = isExtraType(a.type), bx = isExtraType(b.type);
                        if (ax != bx) return ax; // evict opt-in networks/computers first
                        if (a.conf != b.conf) return a.conf < b.conf;
                        return a.lastSeenMs < b.lastSeenMs;
                    });
                store.erase(victim);
            }
            det.firstSeenMs = det.lastSeenMs = millis();
            det.ridEmitMs = det.lastSeenMs;
            det.sightings = 1;
            det.rssiPeak = det.rssi;
            store.push_back(det);
            snapshot = det;
            isNew = true;
        } else {
            { int sum = (int)it->rssi * 3 + det.rssi; it->rssi = (int8_t)((sum + (sum < 0 ? -2 : 2)) / 4); } // rounded, no deadband
            if (det.rssi > it->rssiPeak) it->rssiPeak = det.rssi;
            it->lastSeenMs = millis();
            it->sightings++;
            if (det.channel) it->channel = det.channel;
            if (det.name[0]) strlcpy(it->name, det.name, sizeof(it->name));
            if (det.vendor) it->vendor = det.vendor;
            if (det.conf > it->conf) { upgraded = it->conf < DetectorEngine::instance().minConfidence() && det.conf >= DetectorEngine::instance().minConfidence(); it->conf = det.conf; }
            if (det.rid.valid) {
                bool changed = mergeRemoteId(it->rid, det.rid);
                memcpy(it->mac, det.mac, 6); // track latest address for hunt
                it->ble = det.ble;
                // Enriched updates (moving drone) at most 1 Hz.
                if (changed && millis() - it->ridEmitMs >= 1000) {
                    it->ridEmitMs = millis();
                    ridUpdate = true;
                }
            }
            snapshot = *it;
        }
    }
    if (isNew || upgraded || ridUpdate) fireEvent(DetectorEvent::DETECTED, snapshot);
}

// ---- Evil-twin tracking (SquachWatch noteApBeacon rules) ----
struct ApSeen {
    char ssid[33];
    uint8_t bssid[6];
    bool encrypted;
    uint32_t lastSeenMs;
};
ApSeen aps[32];
size_t apCount = 0;

bool noteApBeacon(const uint8_t bssid[6], const char *ssid, bool encrypted) {
    if (!ssid[0]) return false;
    uint32_t now = millis();
    // Expire stale records (10 min) so old APs can't flag new ones forever.
    for (size_t i = 0; i < apCount;) {
        if (now - aps[i].lastSeenMs > 600000) aps[i] = aps[--apCount];
        else i++;
    }
    bool flag = false;
    for (size_t i = 0; i < apCount; i++) {
        if (strncmp(aps[i].ssid, ssid, sizeof(aps[i].ssid) - 1) != 0) continue;
        if (memcmp(aps[i].bssid, bssid, 6) == 0) {
            aps[i].encrypted = encrypted;
            aps[i].lastSeenMs = now;
            return false;
        }
        // Same vendor OUI: mesh node / other band. Different vendor but
        // same security posture: can't call it. Otherwise evil twin.
        if (memcmp(aps[i].bssid, bssid, 3) != 0 && aps[i].encrypted != encrypted) flag = true;
    }
    if (flag) return true;
    // Record this BSSID too (quiet second APs were previously never stored).
    if (apCount < sizeof(aps) / sizeof(aps[0])) {
        strlcpy(aps[apCount].ssid, ssid, sizeof(aps[0].ssid));
        memcpy(aps[apCount].bssid, bssid, 6);
        aps[apCount].encrypted = encrypted;
        aps[apCount].lastSeenMs = now;
        apCount++;
    } else {
        size_t v = 0;
        for (size_t i = 1; i < apCount; i++)
            if (aps[i].lastSeenMs < aps[v].lastSeenMs) v = i;
        strlcpy(aps[v].ssid, ssid, sizeof(aps[0].ssid));
        memcpy(aps[v].bssid, bssid, 6);
        aps[v].encrypted = encrypted;
        aps[v].lastSeenMs = now;
    }
    return false;
}

// ---- Deauth-flood tracking (SquachWatch thresholds) ----
constexpr uint8_t DEAUTH_THRESHOLD = 12;   // frames from one sender in window
constexpr uint8_t DEAUTH_BCAST = 6;        // ...or this many to broadcast
constexpr uint32_t DEAUTH_WINDOW_MS = 3000;
constexpr uint32_t DEAUTH_COOLDOWN_MS = 15000;
struct DeauthSender {
    uint8_t mac[6];
    uint32_t winStart;
    uint8_t count;
    uint8_t bcastCount;
    uint32_t lastFireMs;
};
DeauthSender deauthSenders[8] = {};

void processDeauth(const WifiObs &o) {
    uint32_t now = millis();
    DeauthSender *s = nullptr;
    for (auto &c : deauthSenders)
        if (memcmp(c.mac, o.mac, 6) == 0) s = &c;
    if (!s) {
        for (auto &c : deauthSenders)
            if ((!c.winStart || now - c.winStart > DEAUTH_WINDOW_MS) && (!c.lastFireMs || now - c.lastFireMs > DEAUTH_COOLDOWN_MS)) {
                s = &c;
                break;
            }
        if (!s) return;
        memcpy(s->mac, o.mac, 6);
        s->winStart = now;
        s->count = 0;
        s->bcastCount = 0;
        s->lastFireMs = 0;
    }
    if (now - s->winStart > DEAUTH_WINDOW_MS) {
        s->winStart = now;
        s->count = 0;
        s->bcastCount = 0;
    }
    if (s->count < 255) s->count++;
    if (o.flag && s->bcastCount < 255) s->bcastCount++;
    bool burst = s->count >= DEAUTH_THRESHOLD || s->bcastCount >= DEAUTH_BCAST;
    if (burst && (!s->lastFireMs || now - s->lastFireMs > DEAUTH_COOLDOWN_MS)) {
        s->lastFireMs = now;
        Detection d;
        memcpy(d.mac, o.mac, 6);
        d.type = DetectionType::DEAUTH;
        d.conf = confidenceFor(DetectionType::DEAUTH);
        d.rssi = o.rssi;
        d.channel = o.channel;
        d.vendor = "Deauth flood";
        upsert(d);
    }
}

void processWifiObs(const WifiObs &o) {
    noteHunt(o.mac, o.rssi);
    if (o.kind == 2) {
        processDeauth(o);
        return;
    }
    Detection d;
    memcpy(d.mac, o.mac, 6);
    d.rssi = o.rssi;
    d.channel = o.channel;
    strlcpy(d.name, o.ssid, sizeof(d.name));

    if (o.rid.valid) { // decoded Remote ID beacon/NAN: definitive drone
        d.type = DetectionType::DRONE;
        d.conf = Confidence::HIGH_CONF;
        d.vendor = "RemoteID";
        d.rid = o.rid;
        if (o.rid.uasId[0]) strlcpy(d.name, o.rid.uasId, sizeof(d.name));
        upsert(d);
        return;
    }

    if (o.kind == 3) { // pwnagotchi beacon, name already extracted
        d.type = DetectionType::HACKER;
        d.conf = Confidence::HIGH_CONF;
        d.vendor = "Pwnagotchi";
        upsert(d);
        return;
    }
    if (o.kind == 1) { // beacon
        if (noteApBeacon(o.mac, o.ssid, o.flag)) {
            Detection twin = d;
            twin.type = DetectionType::EVILTWIN;
            twin.conf = confidenceFor(DetectionType::EVILTWIN);
            twin.vendor = "Evil twin?";
            upsert(twin);
        }
        d.type = lookupSsid(o.ssid);
        if (d.type != DetectionType::UNKNOWN) {
            d.vendor = ssidVendorName(o.ssid);
            d.conf = confidenceFor(d.type);
            upsert(d);
            return;
        }
        if (isP2pCamSsid(o.ssid)) {
            d.type = DetectionType::CAMERA;
            d.conf = Confidence::MED_CONF;
            d.vendor = "P2P camera";
            upsert(d);
            return;
        }
        // Unmatched AP: known-vendor OUI, else report it as a plain network (opt-in).
        Confidence conf;
        d.type = lookupOui(o.mac, &conf);
        if (d.type != DetectionType::UNKNOWN) {
            d.conf = conf;
            d.vendor = ouiVendor(o.mac);
            upsert(d);
            return;
        }
        if (DetectorEngine::instance().reportNetworks()) {
            d.type = DetectionType::NETWORK;
            d.conf = Confidence::HIGH_CONF; // a heard beacon is definitely a network
            d.vendor = ouiVendor(o.mac);
            upsert(d);
        }
        return;
    }
    // Client frame (probe request / data): known-vendor OUI, else a computer (opt-in).
    Confidence conf;
    d.type = lookupOui(o.mac, &conf);
    if (d.type != DetectionType::UNKNOWN) {
        d.conf = conf;
        d.vendor = ouiVendor(o.mac);
        upsert(d);
        return;
    }
    if (DetectorEngine::instance().reportComputers()) {
        d.type = DetectionType::COMPUTER;
        d.conf = Confidence::HIGH_CONF; // a client actively transmitting is a real device
        d.vendor = (o.mac[0] & 0x02) ? "random MAC" : ouiVendor(o.mac); // bit1 = locally-administered
        upsert(d);
    }
}

// ---- WiFi promiscuous callback: minimal work, queue and leave ----
void IRAM_ATTR wifiRxCb(void *buf, wifi_promiscuous_pkt_type_t type) {
    const wifi_promiscuous_pkt_t *pkt = (const wifi_promiscuous_pkt_t *)buf;
    if (!pkt || !wifiQ) return;
    const uint8_t *f = pkt->payload;
    uint16_t len = pkt->rx_ctrl.sig_len;
    if (len < 24) return;
    uint8_t fc0 = f[0];
    uint8_t ftype = (fc0 & 0x0C) >> 2;
    uint8_t subtype = (fc0 & 0xF0) >> 4;

    WifiObs o = {};
    o.rssi = pkt->rx_ctrl.rssi;
    o.channel = pkt->rx_ctrl.channel;

    if (ftype == 0 && subtype == 8) { // beacon
        memcpy(o.mac, f + 16, 6);     // BSSID
        o.kind = 1;
        o.flag = (len > 35) && ((f[34] & 0x10) != 0); // privacy bit
        // SSID is the first IE at offset 36.
        if (len >= 38 && f[36] == 0x00) {
            uint8_t sl = f[37] > 32 ? 32 : f[37];
            if (38 + sl <= len) {
                memcpy(o.ssid, f + 38, sl);
                o.ssid[sl] = 0;
            }
        }
        extractWifiBeaconRemoteId(f, len, o.rid);
        char pwn[33];
        if (pwnagotchiName(f, len, pwn, sizeof(pwn))) {
            memcpy(o.mac, f + 10, 6);
            o.kind = 3;
            strlcpy(o.ssid, pwn, sizeof(o.ssid));
        }
        xQueueSendFromISR(wifiQ, &o, nullptr);
    } else if (ftype == 0 && subtype == 13) { // action: WiFi NAN Remote ID
        memcpy(o.mac, f + 10, 6);
        o.kind = 1;
        if (extractWifiNanRemoteId(f, len, o.rid)) xQueueSendFromISR(wifiQ, &o, nullptr);
    } else if (ftype == 0 && (subtype == 12 || subtype == 10)) { // deauth/disassoc
        memcpy(o.mac, f + 10, 6);
        o.kind = 2;
        o.flag = true;
        for (int i = 4; i < 10; i++)
            if (f[i] != 0xFF) o.flag = false;
        xQueueSendFromISR(wifiQ, &o, nullptr);
    } else if (ftype == 0 && subtype == 4) { // probe request
        memcpy(o.mac, f + 10, 6);
        o.kind = 0;
        xQueueSendFromISR(wifiQ, &o, nullptr);
    } else if (ftype == 2) { // data: SA only (DA is usually the AP, already beaconing)
        memcpy(o.mac, f + 10, 6);
        o.kind = 0;
        xQueueSendFromISR(wifiQ, &o, nullptr);
    }
}

// ---- BLE advert parsing (payload bytes only; no std::string in callback) ----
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

void adCopyName(const uint8_t *p, size_t len, char *out, size_t outSz) {
    out[0] = 0;
    size_t n = 0;
    const uint8_t *v = adFind(p, len, 0x09, &n); // complete local name
    if (!v) v = adFind(p, len, 0x08, &n);        // shortened
    if (!v) return;
    if (n >= outSz) n = outSz - 1;
    memcpy(out, v, n);
    out[n] = 0;
}

// 128-bit service UUIDs that matter, canonical text form.
bool uuid128Matches(const uint8_t *le16, const char *canonical) {
    // AD carries 128-bit UUIDs little-endian; format reversed and compare.
    char buf[37];
    static const char hexd[] = "0123456789abcdef";
    int pos = 0;
    for (int i = 15; i >= 0; i--) {
        if (pos == 8 || pos == 13 || pos == 18 || pos == 23) buf[pos++] = '-';
        buf[pos++] = hexd[le16[i] >> 4];
        buf[pos++] = hexd[le16[i] & 0xF];
    }
    buf[pos] = 0;
    return strcmp(buf, canonical) == 0;
}

class DetectorBleCallbacks : public NimBLEScanCallbacks {
    void onDiscovered(const NimBLEAdvertisedDevice *adv) override { handle(adv); }
    void onResult(const NimBLEAdvertisedDevice *adv) override { handle(adv); }

    void handle(const NimBLEAdvertisedDevice *adv) {
        if (!bleQ) return;
        // NimBLE keeps the address LSB-first; flip to printed order so MACs
        // match phone apps (SquachWatch issue #22).
        const uint8_t *raw = adv->getAddress().getBase()->val;
        uint8_t mac[6];
        for (int i = 0; i < 6; i++) mac[i] = raw[5 - i];
        int8_t rssi = (int8_t)adv->getRSSI();
        noteHunt(mac, rssi);

        const std::vector<uint8_t> &pl = adv->getPayload();
        const uint8_t *p = pl.data();
        uint8_t plen = (uint8_t)pl.size();

        Detection d;
        memcpy(d.mac, mac, 6);
        d.rssi = rssi;
        d.ble = true;
        adCopyName(p, plen, d.name, sizeof(d.name));
        if (extractBleRemoteId(p, pl.size(), d.rid)) {
            d.type = DetectionType::DRONE;
            d.conf = Confidence::HIGH_CONF;
            d.vendor = "RemoteID";
            if (d.rid.uasId[0]) strlcpy(d.name, d.rid.uasId, sizeof(d.name));
            xQueueSend(bleQ, &d, 0);
            return;
        }
        const char *label = nullptr;
        bool matchedByName = false;

        // Manufacturer data first (SquachWatch precedence).
        size_t mfgLen = 0;
        const uint8_t *mfg = adFind(p, plen, 0xFF, &mfgLen);
        if (mfg && mfgLen >= 2) {
            uint16_t mfgId = (uint16_t)(mfg[0] | (mfg[1] << 8));
            d.type = lookupMfgId(mfgId);
            label = mfgIdName(mfgId);
            if (d.type == DetectionType::AIRTAG && !isAirTagPayload(p, plen)) {
                d.type = DetectionType::UNKNOWN;
                label = nullptr;
                if (isIBeacon(mfg, (uint8_t)mfgLen)) {
                    d.type = DetectionType::IBEACON;
                } else if (isHomePodSiri(mfg, (uint8_t)mfgLen)) {
                    d.type = DetectionType::LISTENER;
                    label = "HomePod";
                }
            }
        }
        if (d.type == DetectionType::UNKNOWN && isAirTagPayload(p, plen))
            d.type = DetectionType::AIRTAG;
        // Find My tags use random static addresses (top bits 11).
        if (d.type == DetectionType::AIRTAG && (mac[0] & 0xC0) != 0xC0 &&
            !isAirTagPairingPayload(p, plen)) {
            d.type = DetectionType::UNKNOWN;
            label = nullptr;
        }
        if (d.type == DetectionType::UNKNOWN && isAxonBwcPayload(p, plen)) {
            d.type = DetectionType::AXON;
            label = "Axon-BWC";
        }
        if (d.type == DetectionType::UNKNOWN && isFmdnPayload(p, plen)) {
            d.type = DetectionType::GOOGLE_TAG;
            label = "FindHub";
        }
        if (d.type == DetectionType::UNKNOWN) {
            if (uint16_t u = serviceDataUuid(p, plen)) {
                d.type = lookupUuid(u);
                label = uuidName(u);
            }
        }
        // 16-bit service UUID list (0x02 incomplete / 0x03 complete).
        if (d.type == DetectionType::UNKNOWN) {
            for (uint8_t adType : {0x03, 0x02}) {
                size_t n = 0;
                const uint8_t *v = adFind(p, plen, adType, &n);
                if (!v) continue;
                for (size_t i = 0; i + 1 < n && d.type == DetectionType::UNKNOWN; i += 2) {
                    uint16_t u = (uint16_t)(v[i] | (v[i + 1] << 8));
                    if (u == 0xFEAA) continue; // Eddystone/FindHub handled by frame type
                    d.type = lookupUuid(u);
                    if (d.type != DetectionType::UNKNOWN) label = uuidName(u);
                }
                if (d.type != DetectionType::UNKNOWN) break;
            }
        }
        // 128-bit service UUIDs (0x06/0x07): Flock accessory, HeyCyan
        // glasses, WardriveESP bridge (SquachWatch's exact signatures).
        if (d.type == DetectionType::UNKNOWN) {
            for (uint8_t adType : {0x07, 0x06}) {
                size_t n = 0;
                const uint8_t *v = adFind(p, plen, adType, &n);
                if (!v) continue;
                for (size_t i = 0; i + 16 <= n && d.type == DetectionType::UNKNOWN; i += 16) {
                    if (uuid128Matches(v + i, "e8ccbb38-9532-46a8-9fe5-1814df172e6f")) {
                        d.type = DetectionType::FLOCK;
                    } else if (uuid128Matches(v + i, "7905fff0-b5ce-4e99-a40f-4b1e122d00d0")) {
                        d.type = DetectionType::META;
                        label = "HeyCyan";
                    } else if (uuid128Matches(v + i, "47686f73-7445-5350-4272-696467655376") ||
                               uuid128Matches(v + i, "0547686f-7374-4553-5042-726964675354")) {
                        d.type = DetectionType::HACKER;
                        label = "WardriveESP";
                    }
                }
                if (d.type != DetectionType::UNKNOWN) break;
            }
        }
        if (d.type == DetectionType::UNKNOWN && d.name[0]) {
            d.type = lookupBtName(d.name);
            matchedByName = d.type != DetectionType::UNKNOWN;
            if (matchedByName) label = nullptr;
        }
        if (d.type == DetectionType::UNKNOWN) return;

        d.conf = confidenceFor(d.type);
        if (d.type == DetectionType::HACKER)
            d.conf = matchedByName ? Confidence::MED_CONF : Confidence::HIGH_CONF;
        if (d.type == DetectionType::LISTENER && label && strcmp(label, "HomePod") == 0)
            d.conf = Confidence::HIGH_CONF;
        if (d.type == DetectionType::FLOCK && matchedByName && isBareSerialName(d.name))
            d.conf = Confidence::LOW_CONF;

        // Vendor label, mirroring SquachWatch's choices.
        switch (d.type) {
            case DetectionType::AIRTAG: d.vendor = "Apple"; break;
            case DetectionType::DRONE: d.vendor = "DroneID"; break;
            case DetectionType::META: d.vendor = label ? label : "Meta"; break;
            case DetectionType::RAVEN: d.vendor = "Raven"; break;
            case DetectionType::FLOCK: d.vendor = "Flock-BLE"; break;
            case DetectionType::SAMSUNG_TAG: d.vendor = "Samsung"; break;
            case DetectionType::GOOGLE_TAG: d.vendor = label ? label : "Google"; break;
            case DetectionType::TILE: d.vendor = "Tile"; break;
            case DetectionType::AXON: d.vendor = label ? label : "Axon"; break;
            case DetectionType::IBEACON: d.vendor = "iBeacon"; break;
            case DetectionType::HACKER:
                d.vendor = (label && strcmp(label, "Flipper") != 0) ? label : "Flipper";
                break;
            case DetectionType::LISTENER: d.vendor = label ? label : "Sonos"; break;
            default: d.vendor = label ? label : "BLE"; break;
        }
        xQueueSend(bleQ, &d, 0);
    }
};
DetectorBleCallbacks bleCallbacks;

void stopBle() {
    if (!bleUp) return;
    if (NimBLEScan *scan = NimBLEDevice::getScan()) scan->stop();
    bleRestorePublicAddress();
    // Full host+controller teardown. Measured on ESP32-S3: leaving NimBLE
    // "initialized" keeps ~58 KiB of internal RAM hostage, and later BLE
    // tools then die at radioHasMemForBle() (48 KiB contiguous gate).
    NimBLEDevice::deinit(true);
    bleUp = false;
}

void stopWifi() {
    if (!wifiUp) return;
    esp_wifi_set_promiscuous(false);
    esp_wifi_set_promiscuous_rx_cb(nullptr);
    esp_wifi_stop();
    // Raw esp_wifi_init() bypasses Arduino's WiFi bookkeeping, so
    // WiFi.mode(WIFI_OFF) cannot deinit it: call the driver directly or
    // ~60 KiB of WiFi buffers stay hostage (measured on ESP32-S3).
    esp_wifi_deinit();
    wifiUp = false;
}

// Set while pickRadio() swaps radios under the running task, which must not touch
// the WiFi driver as it is being torn down.
volatile bool radioSwapping = false;

bool startWifi() {
    if (!radioHasMemForWifi()) {
        Serial.println("[detector] not enough contiguous DMA memory for WiFi");
        return false;
    }
    ensureWifiPlatform();
    nvs_flash_init();
    // Passive-listener init config: the sdkconfig defaults (static_rx 4,
    // dynamic_rx 16, static_tx 4, mgmt_sbuf 16, rx_mgmt 5) spend most of the
    // internal DMA pool on buffers a promiscuous sniffer never needs.
    // dynamic_rx stays >= rx_ba_win (6); mgmt_sbuf 6 is the driver minimum.
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    cfg.dynamic_rx_buf_num = 6;
    cfg.static_tx_buf_num = 2;
    cfg.mgmt_sbuf_num = 6;
    esp_err_t e = esp_wifi_init(&cfg);
    if (e != ESP_OK && e != ESP_ERR_WIFI_INIT_STATE) {
        Serial.printf("[detector] wifi_init: %s\n", esp_err_to_name(e));
        return false;
    }
    // Initialized: stop() must deinit even if start() below fails.
    wifiUp = true;
    esp_wifi_set_storage(WIFI_STORAGE_RAM);
    esp_wifi_set_mode(WIFI_MODE_STA);
    e = esp_wifi_start();
    if (e != ESP_OK && e != ESP_ERR_WIFI_INIT_STATE) {
        Serial.printf("[detector] wifi_start: %s\n", esp_err_to_name(e));
        stopWifi();
        return false;
    }
    wifi_promiscuous_filter_t filt = {};
    filt.filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT | WIFI_PROMIS_FILTER_MASK_DATA;
    esp_wifi_set_promiscuous_filter(&filt);
    esp_wifi_set_promiscuous_rx_cb(wifiRxCb);
    esp_wifi_set_promiscuous(true);
    return true;
}

bool startBle() {
    if (NimBLEDevice::getAdvertising() && NimBLEDevice::getAdvertising()->isAdvertising())
        NimBLEDevice::getAdvertising()->stop();
    if (!NimBLEDevice::init("")) {
        Serial.println("[detector] BLE init failed (memory)");
        return false;
    }
    bleUp = true;
    // Active scan transmits SCAN_REQ: use the per-boot random address, not
    // the public eFuse MAC (restored in stopBle).
    bleUseRandomScanAddress();
    NimBLEScan *scan = NimBLEDevice::getScan();
    if (!scan) {
        stopBle();
        return false;
    }
    scan->setScanCallbacks(&bleCallbacks);
    scan->setActiveScan(true);
    scan->setInterval(100);
    scan->setWindow(99);
    scan->setDuplicateFilter(false);
    scan->setMaxResults(0);
    if (!scan->start(0, false, false)) { // 0 = scan forever
        Serial.println("[detector] BLE scan start failed");
        stopBle();
        return false;
    }
    return true;
}

void expireStale() {
    uint32_t now = millis();
    std::vector<Detection> lost;
    {
        StoreLock lock;
        for (auto it = store.begin(); it != store.end();) {
            if (now - it->lastSeenMs > EXPIRY_MS) {
                lost.push_back(*it);
                it = store.erase(it);
            } else
                ++it;
        }
    }
    for (auto &d : lost) fireEvent(DetectorEvent::LOST, d);
}

// Frees a task that has parked itself. One that is still busy is left alone: it may
// hold the serial lock in a write that a slow phone blocks for seconds, and deleting it
// then would keep the lock taken and the board mute. It parks as soon as it gets out.
// False while it is still busy.
bool reapTask() {
    if (!detectorTask) return true;
    if (!taskExited) return false;
    if (detectorTaskPsram) vTaskDeleteWithCaps(detectorTask);
    else vTaskDelete(detectorTask);
    detectorTask = nullptr;
    return true;
}

} // namespace

void detectorTaskFn(void *) {
    DetectorEngine &e = DetectorEngine::instance();
    size_t chIdx = 0;
    uint32_t lastHop = 0, lastExpire = 0, lastHuntEmit = 0;
    while (taskRun) {
        WifiObs o;
        while (taskRun && xQueueReceive(wifiQ, &o, 0) == pdTRUE) processWifiObs(o);
        Detection d;
        while (taskRun && xQueueReceive(bleQ, &d, 0) == pdTRUE) upsert(d);

        uint32_t now = millis();
        if (wifiUp && !radioSwapping && e._mode == DetectorMode::FULL_SCAN && now - lastHop >= DWELL_MS) {
            lastHop = now;
            uint8_t ch = CHANNELS[chIdx++ % (sizeof(CHANNELS) / sizeof(CHANNELS[0]))];
            esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
            e._channel = ch;
        }
        if (now - lastExpire >= 1000) {
            lastExpire = now;
            expireStale();
        }
        if (e.hunting() && huntSeen && now - huntSeenMs <= 3000 && now - lastHuntEmit >= 250) { // stale hunt RSSI stops after 3s silence
            lastHuntEmit = now;
            Detection hd;
            memcpy(hd.mac, e._huntMac, 6);
            hd.rssi = huntRssi;
            hd.lastSeenMs = huntSeenMs;
            if (e._cb) e._cb(DetectorEvent::HUNT_RSSI, hd);
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    taskExited = true;
    // A task created WithCaps must be deleted with vTaskDeleteWithCaps(),
    // and its self-deletion spawns a temporary cleanup task (and aborts if
    // that fails). Park instead; stop() deletes us from its context.
    vTaskSuspend(nullptr);
}

DetectorEngine &DetectorEngine::instance() {
    static DetectorEngine e;
    return e;
}

bool DetectorEngine::start(DetectorMode mode, uint8_t fixedCh) {
    if (mode == DetectorMode::STOPPED) {
        stop();
        return true;
    }
    if (!storeMx) storeMx = xSemaphoreCreateRecursiveMutex();
    if (!wifiQ) wifiQ = createQueue(64, sizeof(WifiObs));
    if (!bleQ) bleQ = createQueue(32, sizeof(Detection));
    fixedChannel = fixedCh;

    if (!running()) {
        if (!reapTask()) {
            Serial.println("[detector] still stopping");
            return false;
        }
        if (!bringUpRadios()) {
            stop();
            return false;
        }
    }
    _mode = mode;
    if (mode == DetectorMode::FIXED_CHANNEL && wifiUp) {
        esp_wifi_set_channel(fixedChannel, WIFI_SECOND_CHAN_NONE);
        _channel = fixedChannel;
    }
    // Detection is ~240 B: without a reserve the vector grows in small
    // chunks (< 4096 B) that the default allocator keeps in internal RAM,
    // competing with the radio stacks. A single reserve > 4096 goes to PSRAM.
    if (psramFound() && store.capacity() < MAX_DETECTIONS) store.reserve(MAX_DETECTIONS);
    if (!detectorTask) {
        taskRun = true;
        taskExited = false;
        detectorTaskPsram = psramFound();
        BaseType_t created = pdFAIL;
        if (detectorTaskPsram) {
            // 8 KiB stack from PSRAM: after WiFi+BLE bring-up internal heap is
            // ~10 KiB (measured) and this task used to fail to be created.
            created = xTaskCreatePinnedToCoreWithCaps(
                detectorTaskFn, "detector", 8192, nullptr, 2, &detectorTask, 1,
                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
            );
            if (created != pdPASS) detectorTaskPsram = false;
        }
        if (created != pdPASS) {
            created = xTaskCreatePinnedToCore(
                detectorTaskFn, "detector", 8192, nullptr, 2, &detectorTask, 1
            );
        }
        if (created != pdPASS) {
            // Silent failure here strands the phone UI in "running" with a
            // dead task (seen on hardware: 8 KiB stack, ~10 KiB heap left).
            Serial.println("[detector] task create failed (low memory)");
            detectorTask = nullptr;
            taskRun = false;
            stop();
            return false;
        }
    }
    return true;
}

// Start both radios if they fit, else only the picked one. True if any came up.
bool DetectorEngine::bringUpRadios() {
    // Radio never serves the phone: take WiFi away from WebUI/AP.
    cleanlyStopWebUiForWiFiFeature();
    // Robust teardown: wifiDisconnect() alone skips a raw esp_wifi_init'd driver a
    // prior tool left in mode-NULL; BLE must never start next to a live one.
    radioForceWifiDown();
    const bool both = radioHasMemForCoexist();
    // BLE first: its controller wants one large contiguous DMA block
    // (~21 KiB measured). WiFi's static buffers fragment the DMA heap,
    // and BLE init after WiFi fails with almost nothing left (1.7 KiB
    // largest block measured). WiFi's gate (15 KiB) still passes after.
    if ((both || _pick == RadioPick::BLE) && !(radioHasMemForBle() && startBle()))
        Serial.println("[detector] BLE scan failed to start");
    if ((both || _pick == RadioPick::WIFI) && !startWifi())
        Serial.println("[detector] WiFi failed to start");
    return bleUp || wifiUp;
}

bool DetectorEngine::pickRadio(RadioPick pick) {
    const RadioPick previous = _pick;
    _pick = pick;
    if (!running()) return true; // takes effect at the next start
    const bool &wanted = pick == RadioPick::WIFI ? wifiUp : bleUp;
    if (wanted) return true;
    radioSwapping = true;
    vTaskDelay(pdMS_TO_TICKS(30)); // let the task finish a channel hop in progress
    stopBle();
    stopWifi();
    _channel = 0;
    bringUpRadios();
    const bool ok = wanted;
    if (!ok) {
        _pick = previous;
        stopBle();
        stopWifi();
        bringUpRadios();
    }
    radioSwapping = false;
    if (!bleUp && !wifiUp) stop(); // never "running" with no radio
    else if (wifiUp && _mode == DetectorMode::FIXED_CHANNEL) {
        esp_wifi_set_channel(fixedChannel, WIFI_SECOND_CHAN_NONE);
        _channel = fixedChannel;
    }
    return ok;
}

void DetectorEngine::stop() {
    _mode = DetectorMode::STOPPED;
    _channel = 0;
    taskRun = false;
    // The task parks itself (it must not free its own WithCaps stack), then is deleted
    // from this context with the matching API.
    for (int i = 0; i < 500 && !reapTask(); i++) vTaskDelay(pdMS_TO_TICKS(10));
    // Full teardown, both stacks: while running the detector holds ~127 KiB
    // (WiFi + NimBLE host + controller DMA pools). Measured on ESP32-S3:
    // leaving the stacks "initialized" keeps that memory hostage and later
    // BLE tools die at radioHasMemForBle() (48 KiB contiguous gate).
    stopBle();
    stopWifi();
}

void DetectorEngine::hunt(const uint8_t mac[6]) {
    if (!mac) {
        _huntActive = false;
        huntSeen = false;
        return;
    }
    memcpy(_huntMac, mac, 6);
    huntSeen = false;
    _huntActive = true;
}

void DetectorEngine::clear() {
    StoreLock lock;
    store.clear();
    apCount = 0;
    memset(deauthSenders, 0, sizeof(deauthSenders));
}

std::vector<Detection> DetectorEngine::snapshot() const {
    StoreLock lock;
    std::vector<Detection> out;
    // One allocation of the final size: incremental growth of a large store
    // would otherwise churn small (< 4096 B) blocks in internal RAM.
    out.reserve(store.size());
    for (auto &d : store)
        if (d.conf >= _minConf) out.push_back(d);
    std::sort(out.begin(), out.end(), [](const Detection &a, const Detection &b) {
        return a.lastSeenMs > b.lastSeenMs;
    });
    return out;
}

size_t DetectorEngine::count() const {
    StoreLock lock;
    size_t n = 0;
    for (auto &d : store)
        if (d.conf >= _minConf) n++;
    return n;
}

// ---- JSON ----
String DetectorEngine::macString(const uint8_t mac[6]) {
    char buf[18];
    snprintf(
        buf, sizeof(buf), "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2], mac[3], mac[4],
        mac[5]
    );
    return String(buf);
}

bool DetectorEngine::parseMac(const String &s, uint8_t mac[6]) {
    // Strict AA:BB:CC:DD:EE:FF only (sscanf accepted junk like -1, 100, trailing text).
    if (s.length() != 17) return false;
    auto hexv = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (int i = 0; i < 6; i++) {
        int hi = hexv(s.c_str()[i * 3]), lo = hexv(s.c_str()[i * 3 + 1]);
        if (hi < 0 || lo < 0) return false;
        if (i < 5 && s.c_str()[i * 3 + 2] != ':') return false;
        mac[i] = (uint8_t)(hi * 16 + lo);
    }
    return true;
}

static String jsonEscape(const char *s) {
    String out;
    for (const char *p = s; *p; p++) {
        unsigned char c = *p;
        if (c == '"' || c == '\\') {
            out += '\\';
            out += (char)c;
        } else if (c >= 0x80) {
            // Pass valid UTF-8 through; replace invalid bytes so JSON.parse
            // on the phone never drops a detection.
            int need = (c >= 0xF0) ? 3 : (c >= 0xE0) ? 2 : (c >= 0xC0) ? 1 : -1;
            bool ok = need > 0;
            for (int i = 1; ok && i <= need; i++) ok = ((unsigned char)p[i] & 0xC0) == 0x80;
            if (ok) { for (int i = 0; i <= need; i++) out += p[i]; p += need; }
            else out += '?';
        } else if (c < 0x20) {
            char b[8];
            snprintf(b, sizeof(b), "\\u%04x", c);
            out += b;
        } else
            out += (char)c;
    }
    return out;
}

static const char *confName(Confidence c) {
    return c == Confidence::HIGH_CONF ? "high" : c == Confidence::MED_CONF ? "med" : "low";
}


static String remoteIdJson(const RemoteIdInfo &r) {
    char buf[96];
    auto num = [&](const char *fmt, double v) {
        snprintf(buf, sizeof(buf), fmt, v);
        return String(buf);
    };
    String j = "{\"source\":\"" + jsonEscape(r.source) + "\"";
    if (r.hasBasic) {
        j += ",\"id\":\"" + jsonEscape(r.uasId) + "\"";
        j += ",\"idType\":" + String((int)r.idType);
        j += ",\"uaType\":" + String((int)r.uaType);
    }
    if (r.hasSelfId) j += ",\"selfId\":\"" + jsonEscape(r.selfId) + "\"";
    if (r.hasOperatorId) j += ",\"operatorId\":\"" + jsonEscape(r.operatorId) + "\"";
    if (r.hasLocation) {
        j += ",\"status\":" + String((int)r.status);
        j += ",\"lat\":" + num("%.7f", r.latE7 / 1e7);
        j += ",\"lon\":" + num("%.7f", r.lonE7 / 1e7);
        j += ",\"altM\":" + (r.hasAltitude ? num("%.1f", r.altitudeM) : String("null"));
        j += ",\"heightM\":" + (r.hasHeight ? num("%.1f", r.heightM) : String("null"));
        j += ",\"headingDeg\":" + (r.hasHeading ? String((int)r.headingDeg) : String("null"));
        j += ",\"speedMs\":" + (r.hasSpeed ? num("%.2f", r.speedMs) : String("null"));
        j += ",\"vspeedMs\":" + num("%.1f", r.vspeedMs);
        j += ",\"timestampSec\":" + (r.hasTimestamp ? num("%.1f", r.timestampSec) : String("null"));
    }
    if (r.hasSystem) {
        j += ",\"opLocType\":" + String((int)r.opLocType);
        if (r.hasOpPosition) {
            j += ",\"opLat\":" + num("%.7f", r.opLatE7 / 1e7);
            j += ",\"opLon\":" + num("%.7f", r.opLonE7 / 1e7);
        }
        j += ",\"opAltM\":" + (r.hasOpAltitude ? num("%.1f", r.opAltitudeM) : String("null"));
        if (r.systemTimestamp) j += ",\"systemTimestamp\":" + String(r.systemTimestamp);
    }
    j += "}";
    return j;
}

String DetectorEngine::detectionJson(const Detection &d) {
    uint32_t now = millis();
    String j = "{\"mac\":\"" + macString(d.mac) + "\"";
    j += ",\"type\":\"" + String(detectionTypeName(d.type)) + "\"";
    j += ",\"conf\":\"" + String(confName(d.conf)) + "\"";
    j += ",\"rssi\":" + String((int)d.rssi);
    j += ",\"peak\":" + String((int)d.rssiPeak);
    j += ",\"ch\":" + String((int)d.channel);
    j += ",\"ble\":" + String(d.ble ? "true" : "false");
    j += ",\"name\":\"" + jsonEscape(d.name) + "\"";
    j += ",\"vendor\":\"" + jsonEscape(d.vendor ? d.vendor : "") + "\"";
    j += ",\"seen\":" + String(d.sightings);
    j += ",\"ageMs\":" + String(now >= d.lastSeenMs ? now - d.lastSeenMs : 0);
    if (d.rid.valid) j += ",\"rid\":" + remoteIdJson(d.rid);
    j += "}";
    return j;
}

// canRun is capacity (values: see radioCanRunFor); bleUp/wifiUp are what is on.
String radioVerdictJson(const char *owner) {
    const bool running = strcmp(owner, "none") != 0;
    const bool bleLive = radioBleControllerUp();
    const bool wifiLive = radioWifiDriverUp();
    String j = "{\"bleUp\":";
    j += bleLive ? "true" : "false";
    j += ",\"wifiUp\":";
    j += wifiLive ? "true" : "false";
    j += ",\"canRun\":\"" + String(radioCanRun());
    j += "\",\"owner\":\"";
    j += owner;
    j += "\",\"reason\":\"";
    j += radioReasonFor(radioLargestDmaBlock(), running, wifiLive, bleLive);
    j += "\",\"dmaLargest\":" + String((unsigned)radioLargestDmaBlock());
    j += "}";
    return j;
}

String DetectorEngine::statusJson() const {
    String j = "{\"running\":";
    j += running() ? "true" : "false";
    j += ",\"mode\":\"";
    j += _mode == DetectorMode::FULL_SCAN ? "full" : _mode == DetectorMode::FIXED_CHANNEL ? "fixed" : "stopped";
    j += "\",\"channel\":" + String((int)_channel);
    j += ",\"filter\":\"" + String(confName(_minConf)) + "\"";
    j += ",\"reportNetworks\":" + String(_reportNetworks ? "true" : "false");
    j += ",\"reportComputers\":" + String(_reportComputers ? "true" : "false");
    j += ",\"count\":" + String((unsigned)count());
    j += ",\"hunting\":";
    j += _huntActive ? "true" : "false";
    if (_huntActive) j += ",\"huntMac\":\"" + macString(_huntMac) + "\"";
    j += ",\"radio\":" + radioVerdictJson(running() ? "detector" : "none");
    j += "}";
    return j;
}

String DetectorEngine::listJson() const {
    auto snap = snapshot();
    String j = "{\"detections\":[";
    bool first = true;
    for (auto &d : snap) {
        if (!first) j += ",";
        first = false;
        j += detectionJson(d);
    }
    j += "]}";
    return j;
}

// ---- Menu (screened boards; dummy-TFT headless build just runs it) ----
void detectorMenu() {
    DetectorEngine &e = DetectorEngine::instance();
    returnToMenu = false;
    if (!e.running()) e.start();
    drawMainBorderWithTitle("Detector");
    uint32_t lastDraw = 0;
    while (!check(EscPress)) {
        if (millis() - lastDraw >= 500) {
            lastDraw = millis();
            auto snap = e.snapshot();
            drawMainBorderWithTitle("Detector");
            tft.setTextColor(bruceConfig.priColor);
            int y = 40;
            tft.drawString(
                "CH " + String((int)e.channel()) + "  " + String((unsigned)snap.size()) + " found",
                10, y, 1
            );
            y += 16;
            for (auto &d : snap) {
                if (y > tftHeight - 20) break;
                tft.drawString(
                    String(detectionTypeName(d.type)) + " " + String((int)d.rssi) + "dBm " +
                        (d.name[0] ? String(d.name) : DetectorEngine::macString(d.mac)),
                    10, y, 1
                );
                y += 14;
            }
            tft.drawString("ESC: stop + exit", 10, tftHeight - 16, 1);
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    e.stop();
    returnToMenu = true;
}
