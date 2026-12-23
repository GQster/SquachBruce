// Host unit tests for the ESP32 detector module.
//
// WHAT IS TESTED DIRECTLY (real firmware code, no replica):
//   * src/modules/detector/signatures.cpp — compiled and linked as-is.
//   * src/modules/detector/detector.cpp — #included below, so its
//     anonymous-namespace internals (upsert/dedupe, RSSI smoothing,
//     expireStale, noteApBeacon, processDeauth, processWifiObs,
//     wifiRxCb, the NimBLE callback's matching precedence, adFind /
//     adCopyName / uuid128Matches) are the actual firmware functions.
//   * DetectorEngine snapshot/count/JSON/parseMac/macString/hunt.
//
// WHAT IS STUBBED (tests/host/stubs/, see README.md):
//   Arduino String/millis (fake clock), Serial, TFT/menu, esp_wifi,
//   NimBLE device/scan objects, NVS, Bruce wifi/ble helpers.
//   FreeRTOS queues are a real byte-copy FIFO so queued items can be
//   inspected; the recursive mutex is a no-op (single-threaded tests,
//   so store thread-safety is NOT covered). detectorTaskFn's loop and
//   start()/stop() radio bring-up are NOT exercised; the loop's callees
//   are tested individually.
//
// Tests marked CHARACTERIZES pin current behaviour that looks like a
// bug (see README.md "Suspected bugs"); they will need updating if the
// firmware is fixed — that is intentional.
#include "../../src/modules/detector/detector.cpp"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

static int g_checks = 0;
static int g_failures = 0;
static const char *g_section = "";

#define SECTION(name)                                       \
    do {                                                    \
        g_section = name;                                   \
        std::printf("-- %s\n", name);                       \
    } while (0)

#define CHECK(cond)                                                              \
    do {                                                                         \
        g_checks++;                                                              \
        if (!(cond)) {                                                           \
            g_failures++;                                                        \
            std::printf("FAIL [%s] %s:%d: CHECK(%s)\n", g_section, __FILE__,     \
                        __LINE__, #cond);                                        \
        }                                                                        \
    } while (0)

#define CHECK_EQ(actual, expected)                                               \
    do {                                                                         \
        g_checks++;                                                              \
        long long a_ = (long long)(actual);                                      \
        long long e_ = (long long)(expected);                                    \
        if (a_ != e_) {                                                          \
            g_failures++;                                                        \
            std::printf("FAIL [%s] %s:%d: %s == %lld, expected %lld\n",          \
                        g_section, __FILE__, __LINE__, #actual, a_, e_);         \
        }                                                                        \
    } while (0)

#define CHECK_STR(actual, expected)                                              \
    do {                                                                         \
        g_checks++;                                                              \
        const char *a_ = (actual);                                               \
        const char *e_ = (expected);                                             \
        if ((a_ == nullptr) != (e_ == nullptr) ||                                \
            (a_ && e_ && std::strcmp(a_, e_) != 0)) {                            \
            g_failures++;                                                        \
            std::printf("FAIL [%s] %s:%d: %s == \"%s\", expected \"%s\"\n",      \
                        g_section, __FILE__, __LINE__, #actual,                  \
                        a_ ? a_ : "(null)", e_ ? e_ : "(null)");                 \
        }                                                                        \
    } while (0)

#define CHECK_TYPE(actual, expected) CHECK_EQ((int)(actual), (int)(expected))
#define CHECK_CONF(actual, expected) CHECK_EQ((int)(actual), (int)(expected))

// ---- shared fixtures -------------------------------------------------------

struct CapturedEvent {
    DetectorEvent ev;
    Detection d;
};
static std::vector<CapturedEvent> g_events;

static void resetEngine(uint32_t nowMs = 100000) {
    g_fakeMillis = nowMs;
    store.clear();
    apCount = 0;
    std::memset(aps, 0, sizeof(aps));
    std::memset(deauthSenders, 0, sizeof(deauthSenders));
    huntSeen = false;
    huntRssi = -127;
    DetectorEngine &e = DetectorEngine::instance();
    e.setMinConfidence(Confidence::MED_CONF); // firmware default
    e.hunt(nullptr);
    g_events.clear();
    e.onEvent([](DetectorEvent ev, const Detection &d) { g_events.push_back({ev, d}); });
    delete wifiQ;
    delete bleQ;
    wifiQ = xQueueCreate(64, sizeof(WifiObs));
    bleQ = xQueueCreate(32, sizeof(Detection));
    storeMx = xSemaphoreCreateRecursiveMutex();
}

static Detection mkDet(const uint8_t mac[6], DetectionType type, Confidence conf, int rssi) {
    Detection d;
    std::memcpy(d.mac, mac, 6);
    d.type = type;
    d.conf = conf;
    d.rssi = (int8_t)rssi;
    return d;
}

static const Detection *findInStore(const uint8_t mac[6], DetectionType type) {
    for (auto &d : store)
        if (d.type == type && std::memcmp(d.mac, mac, 6) == 0) return &d;
    return nullptr;
}

static int countEvents(DetectorEvent ev) {
    int n = 0;
    for (auto &e : g_events)
        if (e.ev == ev) n++;
    return n;
}

static bool macEq(const uint8_t a[6], const uint8_t b[6]) { return std::memcmp(a, b, 6) == 0; }

// BLE AD-structure builders.
static std::vector<uint8_t> ad(uint8_t type, std::vector<uint8_t> data) {
    std::vector<uint8_t> out;
    out.push_back((uint8_t)(data.size() + 1));
    out.push_back(type);
    out.insert(out.end(), data.begin(), data.end());
    return out;
}
static std::vector<uint8_t> concat(std::vector<std::vector<uint8_t>> parts) {
    std::vector<uint8_t> out;
    for (auto &p : parts) out.insert(out.end(), p.begin(), p.end());
    return out;
}
static std::vector<uint8_t> mfgAd(uint16_t companyId, std::vector<uint8_t> rest) {
    std::vector<uint8_t> data = {(uint8_t)(companyId & 0xFF), (uint8_t)(companyId >> 8)};
    data.insert(data.end(), rest.begin(), rest.end());
    return ad(0xFF, data);
}
static std::vector<uint8_t> nameAd(const char *name, uint8_t type = 0x09) {
    return ad(type, std::vector<uint8_t>(name, name + std::strlen(name)));
}
static std::vector<uint8_t> uuidListAd(uint16_t uuid, uint8_t type = 0x03) {
    return ad(type, {(uint8_t)(uuid & 0xFF), (uint8_t)(uuid >> 8)});
}
static std::vector<uint8_t> serviceDataAd(uint16_t uuid, std::vector<uint8_t> rest = {}) {
    std::vector<uint8_t> data = {(uint8_t)(uuid & 0xFF), (uint8_t)(uuid >> 8)};
    data.insert(data.end(), rest.begin(), rest.end());
    return ad(0x16, data);
}
// 128-bit UUID AD: canonical (big-endian text) bytes go on air reversed.
static std::vector<uint8_t> uuid128Ad(const uint8_t canonical[16], uint8_t type = 0x07) {
    std::vector<uint8_t> data;
    for (int i = 15; i >= 0; i--) data.push_back(canonical[i]);
    return ad(type, data);
}

// Run one fake BLE advert through the real NimBLE callback; returns true
// and fills `out` if it queued a Detection.
static bool runBle(const uint8_t macPrinted[6], int rssi, const std::vector<uint8_t> &payload,
                   Detection &out) {
    NimBLEAdvertisedDevice adv;
    adv.setAddressPrintedOrder(macPrinted);
    adv.setRSSI(rssi);
    adv.setPayload(payload);
    // onResult is private on the derived class; dispatch via the base,
    // exactly as NimBLE itself calls it.
    NimBLEScanCallbacks *cb = &bleCallbacks;
    cb->onResult(&adv);
    return xQueueReceive(bleQ, &out, 0) == pdTRUE;
}

// ---- signature tables: OUI -------------------------------------------------

static void testOui() {
    SECTION("signatures: OUI lookup");
    Confidence conf = Confidence::LOW_CONF;

    // Flock: own MA-L block is HIGH, shared module-vendor blocks are LOW.
    const uint8_t flockHigh[6] = {0xB4, 0x1E, 0x52, 0x01, 0x02, 0x03};
    CHECK_TYPE(lookupOui(flockHigh, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::HIGH_CONF);
    CHECK_STR(ouiVendor(flockHigh), "Flock-MA-L");

    const uint8_t flockLow[6] = {0x24, 0xB2, 0xB9, 0x01, 0x02, 0x03}; // Liteon module block
    CHECK_TYPE(lookupOui(flockLow, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::LOW_CONF);
    CHECK_STR(ouiVendor(flockLow), "Flock-Liteo");

    // First-match-wins: the exact factory-default Flock MACs are checked
    // before the OUI table, so 00:03:7F:50:00:01 is MED while any other
    // address in the same Atheros block is the table's LOW row.
    const uint8_t flockDefault[6] = {0x00, 0x03, 0x7F, 0x50, 0x00, 0x01};
    CHECK_TYPE(lookupOui(flockDefault, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::MED_CONF);
    const uint8_t flockDefault2[6] = {0x00, 0x03, 0x7F, 0x4F, 0x00, 0x16};
    CHECK_TYPE(lookupOui(flockDefault2, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::MED_CONF);
    const uint8_t atherosOther[6] = {0x00, 0x03, 0x7F, 0x50, 0x00, 0x02};
    CHECK_TYPE(lookupOui(atherosOther, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::LOW_CONF);
    CHECK_STR(ouiVendor(flockDefault), "Flock-QCA"); // vendor label still from table

    const uint8_t axon[6] = {0x00, 0x25, 0xDF, 0xAA, 0xBB, 0xCC};
    CHECK_TYPE(lookupOui(axon, &conf), DetectionType::AXON);
    CHECK_CONF(conf, Confidence::HIGH_CONF);

    const uint8_t wyze[6] = {0x2C, 0xAA, 0x8E, 0x00, 0x00, 0x01};
    CHECK_TYPE(lookupOui(wyze, &conf), DetectionType::CAMERA);
    CHECK_CONF(conf, Confidence::HIGH_CONF);

    // Ring: two MED rows, the rest of the block HIGH.
    const uint8_t ringMed[6] = {0xFC, 0x65, 0xDE, 0x00, 0x00, 0x01};
    CHECK_TYPE(lookupOui(ringMed, &conf), DetectionType::RING);
    CHECK_CONF(conf, Confidence::MED_CONF);
    const uint8_t ringHigh[6] = {0xAC, 0x9F, 0xC3, 0x00, 0x00, 0x01};
    CHECK_TYPE(lookupOui(ringHigh, &conf), DetectionType::RING);
    CHECK_CONF(conf, Confidence::HIGH_CONF);

    // Sonos block once mislabelled ALPR: must stay LISTENER/MED.
    const uint8_t sonos[6] = {0x00, 0x0E, 0x58, 0x00, 0x00, 0x01};
    CHECK_TYPE(lookupOui(sonos, &conf), DetectionType::LISTENER);
    CHECK_CONF(conf, Confidence::MED_CONF);

    // Locally-administered Hak5 rows: LOW, never higher (table invariant).
    const uint8_t hak5[6] = {0x02, 0xC0, 0xCA, 0x00, 0x00, 0x01};
    CHECK_TYPE(lookupOui(hak5, &conf), DetectionType::HACKER);
    CHECK_CONF(conf, Confidence::LOW_CONF);

    // Miss: UNKNOWN, vendor nullptr, and *conf deliberately left alone
    // (documented: caller seeds it with the type-level default).
    const uint8_t unknown[6] = {0x00, 0x00, 0x01, 0x02, 0x03, 0x04};
    conf = Confidence::HIGH_CONF;
    CHECK_TYPE(lookupOui(unknown, &conf), DetectionType::UNKNOWN);
    CHECK_CONF(conf, Confidence::HIGH_CONF);
    CHECK(ouiVendor(unknown) == nullptr);
    CHECK_TYPE(lookupOui(nullptr, &conf), DetectionType::UNKNOWN);
    CHECK(ouiVendor(nullptr) == nullptr);
    CHECK_TYPE(lookupOui(flockHigh, nullptr), DetectionType::FLOCK); // conf optional

    // Only the first three octets matter.
    const uint8_t flockHigh2[6] = {0xB4, 0x1E, 0x52, 0xFF, 0xFF, 0xFF};
    CHECK_TYPE(lookupOui(flockHigh2, &conf), DetectionType::FLOCK);
    CHECK_CONF(conf, Confidence::HIGH_CONF);
}

static void testTableInvariants() {
    SECTION("signatures: table invariants (first-match shadowing)");
    CHECK(kOuiCount > 300);
    CHECK(kUuidCount > 0 && kMfgIdCount > 0 && kSsidCount > 0 && kBtClassicCount > 0);

    // No duplicate OUI/UUID/mfg-ID rows: with first-match-wins a duplicate
    // would silently shadow the later row.
    int dupOui = 0, dupUuid = 0, dupMfg = 0, badRow = 0, laAboveLow = 0;
    for (uint16_t i = 0; i < kOuiCount; i++) {
        if (!kOuiTable[i].name || kOuiTable[i].type == DetectionType::UNKNOWN) badRow++;
        if ((kOuiTable[i].b[0] & 0x02) && kOuiTable[i].conf != Confidence::LOW_CONF) laAboveLow++;
        for (uint16_t j = i + 1; j < kOuiCount; j++)
            if (std::memcmp(kOuiTable[i].b, kOuiTable[j].b, 3) == 0) dupOui++;
    }
    for (uint16_t i = 0; i < kUuidCount; i++)
        for (uint16_t j = i + 1; j < kUuidCount; j++)
            if (kUuidTable[i].uuid == kUuidTable[j].uuid) dupUuid++;
    for (uint16_t i = 0; i < kMfgIdCount; i++)
        for (uint16_t j = i + 1; j < kMfgIdCount; j++)
            if (kMfgIdTable[i].mfgId == kMfgIdTable[j].mfgId) dupMfg++;
    CHECK_EQ(dupOui, 0);
    CHECK_EQ(dupUuid, 0);
    CHECK_EQ(dupMfg, 0);
    CHECK_EQ(badRow, 0);
    CHECK_EQ(laAboveLow, 0); // locally-administered rows are LOW at best

    // Every table row is reachable through its lookup (nothing shadowed).
    int unreachable = 0;
    for (uint16_t i = 0; i < kOuiCount; i++) {
        uint8_t mac[6] = {kOuiTable[i].b[0], kOuiTable[i].b[1], kOuiTable[i].b[2], 0, 0, 1};
        Confidence c;
        // Skip the two exact Flock-default MACs' block row (00:03:7F):
        // reachable via other host parts, checked in testOui.
        if (lookupOui(mac, &c) != kOuiTable[i].type || c != kOuiTable[i].conf) unreachable++;
    }
    CHECK_EQ(unreachable, 0);
}

static void testUuidAndMfg() {
    SECTION("signatures: BLE UUID + manufacturer ID");
    CHECK_TYPE(lookupUuid(0xFEED), DetectionType::TILE);
    CHECK_TYPE(lookupUuid(0xFEEC), DetectionType::TILE);
    CHECK_TYPE(lookupUuid(0xFD5F), DetectionType::META); // Ray-Ban Meta specific
    CHECK_STR(uuidName(0xFD5F), "RayBanMeta");
    CHECK_TYPE(lookupUuid(0x3081), DetectionType::HACKER); // Flipper variants
    CHECK_TYPE(lookupUuid(0x3082), DetectionType::HACKER);
    CHECK_TYPE(lookupUuid(0x3083), DetectionType::HACKER);
    CHECK_TYPE(lookupUuid(0x3100), DetectionType::RAVEN);
    CHECK_TYPE(lookupUuid(0xFFFA), DetectionType::DRONE); // OpenDroneID
    CHECK_TYPE(lookupUuid(0xFD5A), DetectionType::SAMSUNG_TAG);
    CHECK_TYPE(lookupUuid(0xFE6B), DetectionType::AXON);
    CHECK_TYPE(lookupUuid(0x1101), DetectionType::SKIMMER);
    CHECK_TYPE(lookupUuid(0x1234), DetectionType::UNKNOWN);
    CHECK(uuidName(0x1234) == nullptr);
    CHECK_TYPE(lookupUuid(0x0000), DetectionType::UNKNOWN);

    CHECK_TYPE(lookupMfgId(0x004C), DetectionType::AIRTAG); // Apple (gated by payload in engine)
    CHECK_STR(mfgIdName(0x004C), "Apple");
    CHECK_TYPE(lookupMfgId(0x09C8), DetectionType::FLOCK); // XUNTONG, Flock BLE supplier
    CHECK_TYPE(lookupMfgId(0x01AB), DetectionType::META);
    CHECK_TYPE(lookupMfgId(0x034D), DetectionType::AXON);
    CHECK_TYPE(lookupMfgId(0x05A7), DetectionType::LISTENER); // Sonos
    CHECK_TYPE(lookupMfgId(0xFFFF), DetectionType::UNKNOWN);
    CHECK(mfgIdName(0xFFFF) == nullptr);
    // Quest-headset Meta ID deliberately absent.
    CHECK_TYPE(lookupMfgId(0x058E), DetectionType::UNKNOWN);
}

static void testBtNames() {
    SECTION("signatures: BT advertised names");
    CHECK_TYPE(lookupBtName("HC-05"), DetectionType::SKIMMER);
    CHECK_TYPE(lookupBtName("hc-06"), DetectionType::SKIMMER); // exact table, case-insensitive
    CHECK_TYPE(lookupBtName("Flock_Setup"), DetectionType::FLOCK);
    CHECK_TYPE(lookupBtName("FS Ext Battery"), DetectionType::FLOCK);
    CHECK_TYPE(lookupBtName("My Flock Cam"), DetectionType::FLOCK);   // substring
    CHECK_TYPE(lookupBtName("Penguin-123"), DetectionType::FLOCK);
    CHECK_TYPE(lookupBtName("Axon Body 3"), DetectionType::AXON);
    CHECK_TYPE(lookupBtName("Flipper Rex"), DetectionType::HACKER);
    CHECK_TYPE(lookupBtName("WardriveESP-1A2B"), DetectionType::HACKER);
    CHECK_TYPE(lookupBtName("iosESP-1234"), DetectionType::HACKER);
    CHECK_TYPE(lookupBtName("1234567890"), DetectionType::FLOCK); // bare serial (Penguin)
    CHECK_TYPE(lookupBtName("FS-BEC46A"), DetectionType::FLOCK);  // Flock accessory
    CHECK_TYPE(lookupBtName("Living Room TV"), DetectionType::UNKNOWN);
    CHECK_TYPE(lookupBtName(""), DetectionType::UNKNOWN);
    CHECK_TYPE(lookupBtName(nullptr), DetectionType::UNKNOWN);
    // Substring order is first-match too: Flock is checked before Axon.
    CHECK_TYPE(lookupBtName("Flock Axon"), DetectionType::FLOCK);
    // CHARACTERIZES: BT-name substring has no word boundary ("Flockhart"
    // matches), unlike the SSID rule which is exact for bare "Flock".
    CHECK_TYPE(lookupBtName("Flockhart"), DetectionType::FLOCK);

    CHECK(isBareSerialName("0123456789"));
    CHECK(!isBareSerialName("012345678"));   // 9 digits
    CHECK(!isBareSerialName("01234567890")); // 11 digits
    CHECK(!isBareSerialName("012345678a"));
    CHECK(!isBareSerialName(""));
    CHECK(!isBareSerialName(nullptr));

    CHECK(isFlockFsName("FS-BEC46A"));
    CHECK(isFlockFsName("FS-ab12"));          // lowercase hex, minimum 4
    CHECK(!isFlockFsName("FS-abc"));          // too short
    CHECK(!isFlockFsName("FS-Living Room"));  // not hex
    CHECK(!isFlockFsName("FS-1234567890ABC")); // 13 hex digits, too long
    CHECK(!isFlockFsName("fs-BEC46A"));       // prefix is case-sensitive
    CHECK(!isFlockFsName(nullptr));
}

static void testSsids() {
    SECTION("signatures: SSID prefixes + shapes");
    CHECK_TYPE(lookupSsid("AB2-123456"), DetectionType::AXON);
    CHECK_TYPE(lookupSsid("ab3-xyz"), DetectionType::AXON); // case-insensitive prefix
    CHECK_STR(ssidVendorName("AB2-123456"), "Axon-Body2");
    CHECK_TYPE(lookupSsid("flock-setup"), DetectionType::FLOCK);
    CHECK_TYPE(lookupSsid("Flock"), DetectionType::FLOCK);        // exact bare name
    CHECK_TYPE(lookupSsid("FLOCK"), DetectionType::FLOCK);
    CHECK_TYPE(lookupSsid("Flockhart Family WiFi"), DetectionType::UNKNOWN); // not a prefix
    CHECK_TYPE(lookupSsid("Flock Camera net"), DetectionType::FLOCK);
    CHECK_STR(ssidVendorName("Flock Camera net"), "Flock-Cam");
    // CHARACTERIZES (suspected bug): bare "Flock" matches lookupSsid but
    // ssidVendorName has no exact-match rule, so the vendor label is null.
    CHECK(ssidVendorName("Flock") == nullptr);
    CHECK_TYPE(lookupSsid("Pineapple_1A2B"), DetectionType::HACKER);
    CHECK_TYPE(lookupSsid("pwned"), DetectionType::HACKER);
    CHECK_TYPE(lookupSsid("VIOFO_A229"), DetectionType::CAMERA);
    CHECK_TYPE(lookupSsid("GoogleHome1234"), DetectionType::LISTENER);
    CHECK_TYPE(lookupSsid("HomeWiFi"), DetectionType::UNKNOWN);
    CHECK_TYPE(lookupSsid(""), DetectionType::UNKNOWN);
    CHECK_TYPE(lookupSsid(nullptr), DetectionType::UNKNOWN);
    CHECK(ssidVendorName(nullptr) == nullptr);
    CHECK(ssidVendorName("HomeWiFi") == nullptr);

    // P2P camera UID shape: 3-4 capitals, 6 digits, 5 capitals.
    CHECK(isP2pCamSsid("ABCD-123456-ABCDE"));
    CHECK(isP2pCamSsid("ABC-123456-ABCDE"));
    CHECK(!isP2pCamSsid("AB-123456-ABCDE"));    // too few leading capitals
    CHECK(!isP2pCamSsid("ABCDE-123456-ABCDE")); // too many
    CHECK(!isP2pCamSsid("ABCD-12345-ABCDE"));   // 5 digits
    CHECK(!isP2pCamSsid("ABCD-123456-ABCD"));   // 4 trailing capitals
    CHECK(!isP2pCamSsid("abcd-123456-abcde"));  // lowercase
    CHECK(!isP2pCamSsid("ABCD-123456-ABCDEF")); // trailing junk
    CHECK(!isP2pCamSsid(nullptr));
    CHECK_TYPE(lookupSsid("ABCD-123456-ABCDE"), DetectionType::CAMERA);
    CHECK_STR(ssidVendorName("ABCD-123456-ABCDE"), "P2P-Cam");

    // Shape rules shared by lookup + vendor name.
    CHECK_TYPE(lookupSsid("MV123456"), DetectionType::CAMERA); // V380
    CHECK_STR(ssidVendorName("MV123456"), "V380");
    CHECK_TYPE(lookupSsid("MV12345"), DetectionType::UNKNOWN); // needs 6+ digits
    CHECK_TYPE(lookupSsid("E1 Lite_VANTRUE_1234"), DetectionType::CAMERA);
    CHECK_STR(ssidVendorName("E1 Lite_VANTRUE_1234"), "Vantrue");
}

// ---- signature payload parsers ---------------------------------------------

static void testAirTagPayloads() {
    SECTION("signatures: AirTag / Find My payloads");
    // Separated frame: 4C 00 12 19 <status> <key...>
    const uint8_t separated[] = {0x1E, 0xFF, 0x4C, 0x00, 0x12, 0x19, 0x10, 0xAA, 0xBB};
    CHECK(isAirTagPayload(separated, sizeof(separated)));
    uint8_t status = 0;
    CHECK_EQ(airTagFrame(separated, sizeof(separated), &status), 0x19);
    CHECK_EQ(status, 0x10);
    CHECK_EQ(airTagStatusByte(separated, sizeof(separated)), 0x10);

    // Nearby frame: 4C 00 12 02 ..
    const uint8_t nearby[] = {0x06, 0xFF, 0x4C, 0x00, 0x12, 0x02, 0x00};
    CHECK(isAirTagPayload(nearby, sizeof(nearby)));
    CHECK_EQ(airTagFrame(nearby, sizeof(nearby), &status), 0x02);
    CHECK_EQ(airTagStatusByte(nearby, sizeof(nearby)), 0); // status only on 0x19

    // Pairing (not set up): 4C 00 07 19 xx 00 55 — AirTag model 00 55.
    const uint8_t pairing[] = {0x1E, 0xFF, 0x4C, 0x00, 0x07, 0x19, 0x05, 0x00, 0x55, 0x10};
    CHECK(isAirTagPayload(pairing, sizeof(pairing)));
    CHECK(isAirTagPairingPayload(pairing, sizeof(pairing)));
    CHECK_EQ(airTagFrame(pairing, sizeof(pairing), &status), 0x07);
    CHECK_EQ(status, 0x05);

    // AirPods pairing block (model 0E 20) must NOT read as an AirTag,
    // with or without the 1E FF length/type prefix.
    const uint8_t airpods[] = {0x1E, 0xFF, 0x4C, 0x00, 0x07, 0x19, 0x01, 0x0E, 0x20, 0x00};
    CHECK(!isAirTagPayload(airpods, sizeof(airpods)));
    CHECK(!isAirTagPairingPayload(airpods, sizeof(airpods)));
    const uint8_t airpodsBare[] = {0x4C, 0x00, 0x07, 0x19, 0x01, 0x0E, 0x20};
    CHECK(!isAirTagPayload(airpodsBare, sizeof(airpodsBare)));

    // CHARACTERIZES (documented loose match): any 30-byte Apple mfg block
    // whose Continuity type is not 0x07 matches, whatever it really is.
    const uint8_t looseApple[] = {0x1E, 0xFF, 0x4C, 0x00, 0x10, 0x05, 0x01, 0x02};
    CHECK(isAirTagPayload(looseApple, sizeof(looseApple)));

    // Pattern behind other AD structures is still found (raw scan).
    const uint8_t behind[] = {0x02, 0x01, 0x06, 0x1E, 0xFF, 0x4C, 0x00, 0x12, 0x19, 0x00};
    CHECK(isAirTagPayload(behind, sizeof(behind)));

    // CHARACTERIZES (suspected bug): an AirPods pairing block early in
    // the advert makes isAirTagPayload return false immediately,
    // without scanning the rest — a real Find My block later in the
    // same payload is missed.
    const uint8_t airpodsThenTag[] = {0x1E, 0xFF, 0x4C, 0x00, 0x07, 0x19, 0x01, 0x0E, 0x20,
                                      0x4C, 0x00, 0x12, 0x19, 0x10};
    CHECK(!isAirTagPayload(airpodsThenTag, sizeof(airpodsThenTag)));

    // Non-Apple / truncated / null.
    const uint8_t other[] = {0x05, 0xFF, 0x75, 0x00, 0x12, 0x19};
    CHECK(!isAirTagPayload(other, sizeof(other)));
    CHECK(!isAirTagPayload(separated, 3));
    CHECK(!isAirTagPayload(nullptr, 10));
    CHECK(!isAirTagPairingPayload(nullptr, 10));
    CHECK_EQ(airTagFrame(other, sizeof(other), nullptr), 0);
    CHECK_EQ(airTagStatusByte(nullptr, 0), 0);
}

static void testIBeaconHomePod() {
    SECTION("signatures: iBeacon + HomePod Siri");
    uint8_t ibeacon[25] = {0x4C, 0x00, 0x02, 0x15};
    for (int i = 4; i < 25; i++) ibeacon[i] = (uint8_t)i;
    CHECK(isIBeacon(ibeacon, 25));
    CHECK(isIBeacon(ibeacon, 30)); // len >= 25 accepted
    CHECK(!isIBeacon(ibeacon, 24));
    uint8_t wrongType[25];
    std::memcpy(wrongType, ibeacon, 25);
    wrongType[2] = 0x12;
    CHECK(!isIBeacon(wrongType, 25));
    wrongType[2] = 0x02;
    wrongType[0] = 0x75; // not Apple
    CHECK(!isIBeacon(wrongType, 25));
    CHECK(!isIBeacon(nullptr, 25));

    // Hey Siri block: 4C 00 [08 07 <hash2 snr conf class2 rand>] class 0x0007.
    const uint8_t homepod[] = {0x4C, 0x00, 0x08, 0x07, 0xAA, 0xBB, 0x01, 0x02, 0x00, 0x07, 0x55};
    CHECK(isHomePodSiri(homepod, sizeof(homepod)));
    const uint8_t homepodSwapped[] = {0x4C, 0x00, 0x08, 0x07, 0xAA, 0xBB, 0x01, 0x02, 0x07, 0x00, 0x55};
    CHECK(isHomePodSiri(homepodSwapped, sizeof(homepodSwapped))); // either byte order
    const uint8_t iphone[] = {0x4C, 0x00, 0x08, 0x07, 0xAA, 0xBB, 0x01, 0x02, 0x00, 0x02, 0x55};
    CHECK(!isHomePodSiri(iphone, sizeof(iphone))); // different device class
    // Siri block behind another Continuity TLV.
    const uint8_t behind[] = {0x4C, 0x00, 0x10, 0x02, 0xAA, 0xBB,
                              0x08, 0x07, 0x01, 0x02, 0x03, 0x04, 0x00, 0x07, 0x55};
    CHECK(isHomePodSiri(behind, sizeof(behind)));
    CHECK(!isHomePodSiri(homepod, 5)); // truncated TLV
    CHECK(!isHomePodSiri(nullptr, 11));
}

static void testFmdnServiceDataAxon() {
    SECTION("signatures: FMDN / service-data UUID / Axon BWC");
    auto fmdn = serviceDataAd(0xFEAA, {0x40, 0x01, 0x02});
    CHECK(isFmdnPayload(fmdn.data(), (uint8_t)fmdn.size()));
    CHECK_EQ(fmdnFrameType(fmdn.data(), (uint8_t)fmdn.size()), 0x40);
    auto fmdnApart = serviceDataAd(0xFEAA, {0x41});
    CHECK_EQ(fmdnFrameType(fmdnApart.data(), (uint8_t)fmdnApart.size()), 0x41);
    auto eddystone = serviceDataAd(0xFEAA, {0x00, 0xEE}); // Eddystone UID frame
    CHECK(!isFmdnPayload(eddystone.data(), (uint8_t)eddystone.size()));
    CHECK_EQ(fmdnFrameType(eddystone.data(), (uint8_t)eddystone.size()), 0);
    // FEAA in the UUID list (not service data) is not FMDN.
    auto feaaList = uuidListAd(0xFEAA);
    CHECK(!isFmdnPayload(feaaList.data(), (uint8_t)feaaList.size()));
    CHECK(!isFmdnPayload(nullptr, 0));

    auto tile = serviceDataAd(0xFEED, {0x01});
    CHECK_EQ(serviceDataUuid(tile.data(), (uint8_t)tile.size()), 0xFEED);
    // Unknown service-data UUID first, known second: scan continues.
    auto two = concat({serviceDataAd(0x1234), serviceDataAd(0xFD5A)});
    CHECK_EQ(serviceDataUuid(two.data(), (uint8_t)two.size()), 0xFD5A);
    // 0xFFFA OpenDroneID service data is skipped by serviceDataUuid
    // ("their own checks"): extractBleRemoteId decodes it (testRemoteId).
    auto droneId = serviceDataAd(0xFFFA, {0x0D, 0x00});
    CHECK_EQ(serviceDataUuid(droneId.data(), (uint8_t)droneId.size()), 0);
    auto feaaSd = serviceDataAd(0xFEAA, {0x40});
    CHECK_EQ(serviceDataUuid(feaaSd.data(), (uint8_t)feaaSd.size()), 0);
    const uint8_t malformed[] = {0x10, 0x16, 0xED}; // length overruns buffer
    CHECK_EQ(serviceDataUuid(malformed, sizeof(malformed)), 0);
    CHECK_EQ(serviceDataUuid(nullptr, 0), 0);

    const char *bwc = "xxBWCDEVICExx";
    CHECK(isAxonBwcPayload((const uint8_t *)bwc, (uint8_t)std::strlen(bwc)));
    const char *bwcRev = "xxECIVEDCWBxx"; // little-endian 128-bit UUID form
    CHECK(isAxonBwcPayload((const uint8_t *)bwcRev, (uint8_t)std::strlen(bwcRev)));
    const char *bwcPartial = "BWCDEVIC";
    CHECK(!isAxonBwcPayload((const uint8_t *)bwcPartial, (uint8_t)std::strlen(bwcPartial)));
    CHECK(!isAxonBwcPayload(nullptr, 20));
    CHECK(isRecorderVendor("PLAUD"));
    CHECK(!isRecorderVendor("Sonos"));
    CHECK(!isRecorderVendor(nullptr));
}

static void testConfidenceAndNames() {
    SECTION("signatures: confidenceFor / labels / type names");
    CHECK_CONF(confidenceFor(DetectionType::FLOCK), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::AXON), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::SKIMMER), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::CAMERA), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::TILE), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::SAMSUNG_TAG), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::RING), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::EVILTWIN), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::IBEACON), Confidence::HIGH_CONF);
    CHECK_CONF(confidenceFor(DetectionType::META), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::AIRTAG), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::RAVEN), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::DRONE), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::ALPR), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::GOOGLE_TAG), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::DEAUTH), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::HACKER), Confidence::MED_CONF); // base grade
    CHECK_CONF(confidenceFor(DetectionType::LISTENER), Confidence::MED_CONF);
    CHECK_CONF(confidenceFor(DetectionType::UNKNOWN), Confidence::LOW_CONF);
    // Ordering the filter relies on.
    CHECK(Confidence::LOW_CONF < Confidence::MED_CONF);
    CHECK(Confidence::MED_CONF < Confidence::HIGH_CONF);

    CHECK_STR(confidenceLabel(Confidence::HIGH_CONF), "HIGH CONF");
    CHECK_STR(confidenceLabel(Confidence::MED_CONF), "MED CONF");
    CHECK_STR(confidenceLabel(Confidence::LOW_CONF), "LOW CONF");
    CHECK_EQ(confidencePercent(Confidence::HIGH_CONF), 90);
    CHECK_EQ(confidencePercent(Confidence::MED_CONF), 60);
    CHECK_EQ(confidencePercent(Confidence::LOW_CONF), 30);

    CHECK_STR(detectionTypeName(DetectionType::FLOCK), "FLOCK");
    CHECK_STR(detectionTypeName(DetectionType::EVILTWIN), "EVIL TWIN");
    CHECK_STR(detectionTypeName(DetectionType::UNKNOWN), "UNKNOWN");
    CHECK_STR(detectionTypeName(DetectionType::COUNT), "UNKNOWN");
    for (int t = 1; t < (int)DetectionType::COUNT; t++)
        CHECK(std::strcmp(detectionTypeName((DetectionType)t), "UNKNOWN") != 0);
}

static void testPwnagotchi() {
    SECTION("signatures: pwnagotchiName");
    auto frame = [](const char *json) {
        std::vector<uint8_t> f(36, 0); // 24-byte header + 12 fixed params
        f.insert(f.end(), json, json + std::strlen(json));
        return f;
    };
    char out[33];
    auto good = frame("{\"name\":\"rex\",\"pwnd_tot\":42}");
    CHECK(pwnagotchiName(good.data(), (uint32_t)good.size(), out, sizeof(out)));
    CHECK_STR(out, "rex");
    auto spaced = frame("{ \"pwnd_tot\" : 1, \"name\" : \"unit-7\" }");
    CHECK(pwnagotchiName(spaced.data(), (uint32_t)spaced.size(), out, sizeof(out)));
    CHECK_STR(out, "unit-7");
    auto noTot = frame("{\"name\":\"rex\"}"); // JSON alone is not enough
    std::strcpy(out, "untouched");
    CHECK(!pwnagotchiName(noTot.data(), (uint32_t)noTot.size(), out, sizeof(out)));
    CHECK_STR(out, "untouched"); // out left alone on failure
    auto noName = frame("{\"pwnd_tot\":42}");
    CHECK(!pwnagotchiName(noName.data(), (uint32_t)noName.size(), out, sizeof(out)));
    auto ctrl = frame("{\"name\":\"re\x01x\",\"pwnd_tot\":1}"); // control char refused
    CHECK(!pwnagotchiName(ctrl.data(), (uint32_t)ctrl.size(), out, sizeof(out)));
    auto emptyName = frame("{\"name\":\"\",\"pwnd_tot\":1}");
    CHECK(!pwnagotchiName(emptyName.data(), (uint32_t)emptyName.size(), out, sizeof(out)));
    CHECK(!pwnagotchiName(good.data(), 36, out, sizeof(out))); // nothing past header
    CHECK(!pwnagotchiName(nullptr, 100, out, sizeof(out)));
    CHECK(!pwnagotchiName(good.data(), (uint32_t)good.size(), out, 1));
    // Name longer than out: truncated, still a match.
    char small[4];
    CHECK(pwnagotchiName(good.data(), (uint32_t)good.size(), small, sizeof(small)));
    CHECK_STR(small, "rex");
}

// ---- engine store: dedupe / RSSI / expiry / filter -------------------------

static void testUpsertDedupe() {
    SECTION("engine: upsert dedupe");
    resetEngine(100000);
    const uint8_t mac[6] = {0xB4, 0x1E, 0x52, 0x01, 0x02, 0x03};

    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    CHECK_EQ(store.size(), 1);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);
    const Detection *d = findInStore(mac, DetectionType::FLOCK);
    CHECK(d != nullptr);
    CHECK_EQ(d->sightings, 1);
    CHECK_EQ(d->firstSeenMs, 100000);
    CHECK_EQ(d->lastSeenMs, 100000);
    CHECK_EQ(d->rssi, -80);
    CHECK_EQ(d->rssiPeak, -80);

    // Same MAC+type refreshes in place: no second row, no second event,
    // firstSeen preserved, lastSeen/sightings move.
    g_fakeMillis = 105000;
    Detection again = mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -60);
    again.channel = 6;
    std::strcpy(again.name, "flock-x");
    again.vendor = "Flock-MA-L";
    upsert(again);
    CHECK_EQ(store.size(), 1);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);
    d = findInStore(mac, DetectionType::FLOCK);
    CHECK_EQ(d->sightings, 2);
    CHECK_EQ(d->firstSeenMs, 100000);
    CHECK_EQ(d->lastSeenMs, 105000);
    CHECK_EQ(d->channel, 6);
    CHECK_STR(d->name, "flock-x");
    CHECK_STR(d->vendor, "Flock-MA-L");

    // Empty name / zero channel / null vendor on refresh do not clear.
    g_fakeMillis = 106000;
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -60));
    d = findInStore(mac, DetectionType::FLOCK);
    CHECK_EQ(d->channel, 6);
    CHECK_STR(d->name, "flock-x");
    CHECK_STR(d->vendor, "Flock-MA-L");

    // Same MAC, different type: separate row (dedupe key is MAC+type).
    upsert(mkDet(mac, DetectionType::CAMERA, Confidence::HIGH_CONF, -70));
    CHECK_EQ(store.size(), 2);
    // Different MAC, same type: separate row.
    const uint8_t mac2[6] = {0xB4, 0x1E, 0x52, 0x01, 0x02, 0x04};
    upsert(mkDet(mac2, DetectionType::FLOCK, Confidence::HIGH_CONF, -70));
    CHECK_EQ(store.size(), 3);

    // UNKNOWN is dropped entirely.
    upsert(mkDet(mac, DetectionType::UNKNOWN, Confidence::HIGH_CONF, -50));
    CHECK_EQ(store.size(), 3);

    // Confidence only upgrades on refresh, never downgrades.
    resetEngine();
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::LOW_CONF, -80));
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    CHECK_CONF(findInStore(mac, DetectionType::FLOCK)->conf, Confidence::HIGH_CONF);
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::LOW_CONF, -80));
    CHECK_CONF(findInStore(mac, DetectionType::FLOCK)->conf, Confidence::HIGH_CONF);
}

static void testRssiSmoothing() {
    SECTION("engine: RSSI smoothing + peak");
    resetEngine();
    const uint8_t mac[6] = {0x00, 0x25, 0xDF, 0x01, 0x02, 0x03};
    // rssi = (old*3 + new)/4, integer division.
    upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -80));
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssi, -80);
    upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -40));
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssi, -70); // (-240-40)/4
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssiPeak, -40);
    upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -40));
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssi, -63); // rounded (-210-40)/4
    upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -100));
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssi, -72); // rounded
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssiPeak, -40); // peak never decays

    // Rounding removes the old truncation deadband.
    resetEngine();
    upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -50));
    for (int i = 0; i < 20; i++)
        upsert(mkDet(mac, DetectionType::AXON, Confidence::HIGH_CONF, -51));
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->rssi, -50);
    CHECK_EQ(findInStore(mac, DetectionType::AXON)->sightings, 21);
}

static void testExpiry() {
    SECTION("engine: 60s expiry");
    resetEngine(100000);
    const uint8_t mac[6] = {0xB4, 0x1E, 0x52, 0x01, 0x02, 0x03};
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));

    g_fakeMillis = 100000 + 60000; // exactly EXPIRY_MS: still alive (strict >)
    expireStale();
    CHECK_EQ(store.size(), 1);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 0);

    g_fakeMillis = 100000 + 60001;
    expireStale();
    CHECK_EQ(store.size(), 0);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 1);
    CHECK(macEq(g_events.back().d.mac, mac));

    // A refresh extends life from the refresh, not first sighting.
    resetEngine(100000);
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    g_fakeMillis = 150000;
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    g_fakeMillis = 150000 + 60000;
    expireStale();
    CHECK_EQ(store.size(), 1);
    g_fakeMillis = 150000 + 60001;
    expireStale();
    CHECK_EQ(store.size(), 0);

    // Multiple stale entries expire together; fresh ones stay.
    resetEngine(100000);
    const uint8_t a[6] = {0x00, 0x00, 0x01, 0, 0, 1};
    const uint8_t b[6] = {0x00, 0x00, 0x01, 0, 0, 2};
    const uint8_t c[6] = {0x00, 0x00, 0x01, 0, 0, 3};
    upsert(mkDet(a, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    upsert(mkDet(b, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    g_fakeMillis = 130000;
    upsert(mkDet(c, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    g_fakeMillis = 160001;
    expireStale();
    CHECK_EQ(store.size(), 1);
    CHECK(findInStore(c, DetectionType::CAMERA) != nullptr);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 2);
}

static void testConfidenceFilter() {
    SECTION("engine: confidence filter (snapshot/count/events)");
    resetEngine();
    DetectorEngine &e = DetectorEngine::instance();
    const uint8_t low[6] = {0x24, 0xB2, 0xB9, 0, 0, 1};  // Flock LOW OUI
    const uint8_t med[6] = {0x00, 0x0E, 0x58, 0, 0, 1};  // Sonos MED
    const uint8_t high[6] = {0xB4, 0x1E, 0x52, 0, 0, 1}; // Flock HIGH
    upsert(mkDet(low, DetectionType::FLOCK, Confidence::LOW_CONF, -80));
    upsert(mkDet(med, DetectionType::LISTENER, Confidence::MED_CONF, -80));
    upsert(mkDet(high, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    CHECK_EQ(store.size(), 3); // LOW is stored, just filtered from view

    // Default filter is MED+: LOW hidden from snapshot/count, and its
    // DETECTED event never fired.
    CHECK_CONF(e.minConfidence(), Confidence::MED_CONF);
    CHECK_EQ(e.count(), 2);
    CHECK_EQ(e.snapshot().size(), 2);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 2);

    e.setMinConfidence(Confidence::LOW_CONF);
    CHECK_EQ(e.count(), 3);
    CHECK_EQ(e.snapshot().size(), 3);

    e.setMinConfidence(Confidence::HIGH_CONF);
    CHECK_EQ(e.count(), 1);
    CHECK(macEq(e.snapshot()[0].mac, high));

    // LOST is filtered the same way.
    e.setMinConfidence(Confidence::MED_CONF);
    g_fakeMillis += 60001;
    expireStale();
    CHECK_EQ(store.size(), 0);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 2); // LOW entry lost silently

    // LOW later upgraded to HIGH emits DETECTED on crossing the filter.
    resetEngine();
    upsert(mkDet(low, DetectionType::FLOCK, Confidence::LOW_CONF, -80));
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 0);
    upsert(mkDet(low, DetectionType::FLOCK, Confidence::HIGH_CONF, -80));
    CHECK_EQ(e.snapshot().size(), 1);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);
}

static void testEvictionAndSnapshotOrder() {
    SECTION("engine: 128-entry eviction + snapshot order");
    resetEngine(100000);
    // Fill to capacity: 127 HIGH then 1 LOW (newest). Adding one more
    // must evict the LOW entry despite it being freshest.
    for (int i = 0; i < 127; i++) {
        uint8_t mac[6] = {0x00, 0x00, 0x01, 0, (uint8_t)(i >> 8), (uint8_t)i};
        g_fakeMillis = 100000 + (uint32_t)i;
        upsert(mkDet(mac, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    }
    const uint8_t lowMac[6] = {0x00, 0x00, 0x02, 0, 0, 1};
    g_fakeMillis = 200000;
    upsert(mkDet(lowMac, DetectionType::CAMERA, Confidence::LOW_CONF, -80));
    CHECK_EQ(store.size(), MAX_DETECTIONS);
    const uint8_t newMac[6] = {0x00, 0x00, 0x03, 0, 0, 1};
    g_fakeMillis = 200001;
    upsert(mkDet(newMac, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    CHECK_EQ(store.size(), MAX_DETECTIONS);
    CHECK(findInStore(lowMac, DetectionType::CAMERA) == nullptr);
    CHECK(findInStore(newMac, DetectionType::CAMERA) != nullptr);

    // All same confidence: stalest is evicted. (No LOST event either way.)
    resetEngine(100000);
    for (int i = 0; i < 128; i++) {
        uint8_t mac[6] = {0x00, 0x00, 0x01, 0, (uint8_t)(i >> 8), (uint8_t)i};
        g_fakeMillis = 100000 + (uint32_t)i;
        upsert(mkDet(mac, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    }
    g_fakeMillis = 300000;
    upsert(mkDet(newMac, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    const uint8_t stalest[6] = {0x00, 0x00, 0x01, 0, 0, 0};
    CHECK(findInStore(stalest, DetectionType::CAMERA) == nullptr);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 0);

    // Snapshot is newest-first by lastSeen.
    resetEngine(100000);
    const uint8_t a[6] = {0x00, 0x00, 0x01, 0, 0, 1};
    const uint8_t b[6] = {0x00, 0x00, 0x01, 0, 0, 2};
    upsert(mkDet(a, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    g_fakeMillis = 101000;
    upsert(mkDet(b, DetectionType::CAMERA, Confidence::HIGH_CONF, -80));
    auto snap = DetectorEngine::instance().snapshot();
    CHECK_EQ(snap.size(), 2);
    CHECK(macEq(snap[0].mac, b));
    CHECK(macEq(snap[1].mac, a));
    g_fakeMillis = 102000;
    upsert(mkDet(a, DetectionType::CAMERA, Confidence::HIGH_CONF, -80)); // refresh A
    snap = DetectorEngine::instance().snapshot();
    CHECK(macEq(snap[0].mac, a));
}

static void testMacAndJson() {
    SECTION("engine: macString/parseMac/JSON");
    resetEngine(100000);
    const uint8_t mac[6] = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF};
    CHECK(DetectorEngine::macString(mac) == "AA:BB:CC:DD:EE:FF");
    uint8_t parsed[6] = {0};
    CHECK(DetectorEngine::parseMac(String("AA:BB:CC:DD:EE:FF"), parsed));
    CHECK(macEq(parsed, mac));
    CHECK(DetectorEngine::parseMac(String("aa:bb:cc:dd:ee:ff"), parsed));
    CHECK(macEq(parsed, mac));
    CHECK(!DetectorEngine::parseMac(String("AA:BB:CC:DD:EE"), parsed));       // 5 groups
    CHECK(!DetectorEngine::parseMac(String("GG:BB:CC:DD:EE:FF"), parsed));    // non-hex
    CHECK(!DetectorEngine::parseMac(String(""), parsed));
    CHECK(!DetectorEngine::parseMac(String("AABBCCDDEEFF"), parsed));         // no colons
    // Strict format: single-digit groups, trailing junk, signs rejected.
    CHECK(!DetectorEngine::parseMac(String("a:b:c:d:e:f"), parsed));
    CHECK(!DetectorEngine::parseMac(String("AA:BB:CC:DD:EE:FFjunk"), parsed));
    CHECK(!DetectorEngine::parseMac(String("-1:BB:CC:DD:EE:FF"), parsed));
    CHECK(!DetectorEngine::parseMac(String("AA:BB:CC:DD:EE:100"), parsed));

    Detection d = mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -57);
    d.rssiPeak = -40;
    d.channel = 6;
    d.ble = true;
    std::strcpy(d.name, "flock-x");
    d.vendor = "Flock-MA-L";
    d.sightings = 9;
    d.lastSeenMs = 95000; // 5s before fake now
    String j = DetectorEngine::detectionJson(d);
    CHECK(std::strstr(j.c_str(), "\"mac\":\"AA:BB:CC:DD:EE:FF\"") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"type\":\"FLOCK\"") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"conf\":\"high\"") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"rssi\":-57") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"peak\":-40") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"ch\":6") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"ble\":true") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"seen\":9") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"ageMs\":5000") != nullptr);

    // Escaping: quote, backslash, control char; null vendor -> "".
    std::strcpy(d.name, "a\"b\\c\x01");
    d.vendor = nullptr;
    d.lastSeenMs = 200000; // future: age clamps to 0
    j = DetectorEngine::detectionJson(d);
    CHECK(std::strstr(j.c_str(), "\"name\":\"a\\\"b\\\\c\\u0001\"") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"vendor\":\"\"") != nullptr);
    CHECK(std::strstr(j.c_str(), "\"ageMs\":0") != nullptr);

    // status/list JSON reflect filter + store.
    DetectorEngine &e = DetectorEngine::instance();
    upsert(mkDet(mac, DetectionType::FLOCK, Confidence::HIGH_CONF, -57));
    String st = e.statusJson();
    CHECK(std::strstr(st.c_str(), "\"running\":false") != nullptr);
    CHECK(std::strstr(st.c_str(), "\"mode\":\"stopped\"") != nullptr);
    CHECK(std::strstr(st.c_str(), "\"filter\":\"med\"") != nullptr);
    CHECK(std::strstr(st.c_str(), "\"count\":1") != nullptr);
    CHECK(std::strstr(st.c_str(), "\"hunting\":false") != nullptr);
    String list = e.listJson();
    CHECK(std::strstr(list.c_str(), "{\"detections\":[{") != nullptr);
    CHECK(std::strstr(list.c_str(), "AA:BB:CC:DD:EE:FF") != nullptr);
    e.hunt(mac);
    st = e.statusJson();
    CHECK(std::strstr(st.c_str(), "\"hunting\":true") != nullptr);
    CHECK(std::strstr(st.c_str(), "\"huntMac\":\"AA:BB:CC:DD:EE:FF\"") != nullptr);
    e.hunt(nullptr);
}

static void testHuntNote() {
    SECTION("engine: hunt RSSI noting");
    resetEngine();
    DetectorEngine &e = DetectorEngine::instance();
    const uint8_t mac[6] = {0xC0, 0x11, 0x22, 0x33, 0x44, 0x55};
    const uint8_t other[6] = {0xC0, 0x11, 0x22, 0x33, 0x44, 0x56};
    upsert(mkDet(mac, DetectionType::AIRTAG, Confidence::MED_CONF, -60));
    CHECK(!huntSeen); // not hunting yet
    e.hunt(mac);
    CHECK(e.hunting());
    upsert(mkDet(other, DetectionType::AIRTAG, Confidence::MED_CONF, -55));
    CHECK(!huntSeen);
    upsert(mkDet(mac, DetectionType::AIRTAG, Confidence::MED_CONF, -48));
    CHECK(huntSeen);
    CHECK_EQ(huntRssi, -48);
    // Hunt noting happens even for UNKNOWN/unmatched observations
    // (noteHunt runs before the UNKNOWN drop in upsert).
    huntSeen = false;
    upsert(mkDet(mac, DetectionType::UNKNOWN, Confidence::LOW_CONF, -44));
    CHECK(huntSeen);
    CHECK_EQ(huntRssi, -44);
    e.hunt(nullptr);
    CHECK(!e.hunting());
    CHECK(!huntSeen);
}

// ---- deauth flood ------------------------------------------------------------

static WifiObs deauthObs(const uint8_t mac[6], bool broadcast, int rssi = -60, uint8_t ch = 6) {
    WifiObs o = {};
    std::memcpy(o.mac, mac, 6);
    o.rssi = (int8_t)rssi;
    o.channel = ch;
    o.kind = 2;
    o.flag = broadcast;
    return o;
}
static void sendDeauths(const uint8_t mac[6], int n, bool broadcast) {
    for (int i = 0; i < n; i++) processDeauth(deauthObs(mac, broadcast));
}

static void testDeauth() {
    SECTION("engine: deauth-flood threshold/window/cooldown");
    const uint8_t atk[6] = {0x00, 0x00, 0x01, 0xDE, 0xAD, 0x01};
    const uint8_t atk2[6] = {0x00, 0x00, 0x01, 0xDE, 0xAD, 0x02};

    // Unicast threshold: 11 quiet, 12th in the window fires.
    resetEngine(100000);
    sendDeauths(atk, DEAUTH_THRESHOLD - 1, false);
    CHECK_EQ(store.size(), 0);
    sendDeauths(atk, 1, false);
    const Detection *d = findInStore(atk, DetectionType::DEAUTH);
    CHECK(d != nullptr);
    CHECK_CONF(d->conf, Confidence::MED_CONF); // confidenceFor(DEAUTH)
    CHECK_STR(d->vendor, "Deauth flood");
    CHECK_EQ(d->channel, 6);
    CHECK_EQ(d->sightings, 1);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);

    // Broadcast threshold is lower: 5 quiet, 6th fires.
    resetEngine(100000);
    sendDeauths(atk, DEAUTH_BCAST - 1, true);
    CHECK_EQ(store.size(), 0);
    sendDeauths(atk, 1, true);
    CHECK(findInStore(atk, DetectionType::DEAUTH) != nullptr);

    // Mixed: broadcast count is a subset of total count.
    resetEngine(100000);
    sendDeauths(atk, 6, false);
    sendDeauths(atk, 5, true); // total 11, bcast 5: neither threshold
    CHECK_EQ(store.size(), 0);
    sendDeauths(atk, 1, true); // bcast hits 6 (total 12 too)
    CHECK(findInStore(atk, DetectionType::DEAUTH) != nullptr);

    // Senders are tracked independently.
    resetEngine(100000);
    sendDeauths(atk, 11, false);
    sendDeauths(atk2, 11, false);
    CHECK_EQ(store.size(), 0);
    sendDeauths(atk2, 1, false);
    CHECK(findInStore(atk2, DetectionType::DEAUTH) != nullptr);
    CHECK(findInStore(atk, DetectionType::DEAUTH) == nullptr);

    // Window boundary: frame at exactly +3000ms is still in-window
    // (reset is strict >), at +3001ms the count restarts. Fixed window,
    // not sliding: a burst split across the boundary never fires.
    resetEngine(100000);
    sendDeauths(atk, 11, false);
    g_fakeMillis = 100000 + DEAUTH_WINDOW_MS;
    sendDeauths(atk, 1, false);
    CHECK(findInStore(atk, DetectionType::DEAUTH) != nullptr);

    resetEngine(100000);
    sendDeauths(atk, 11, false);
    g_fakeMillis = 100000 + DEAUTH_WINDOW_MS + 1;
    sendDeauths(atk, 11, false);
    CHECK_EQ(store.size(), 0);
    sendDeauths(atk, 1, false); // 12th of the new window
    CHECK(findInStore(atk, DetectionType::DEAUTH) != nullptr);

    // Cooldown: a second burst inside 15s does not re-fire (sightings
    // stays 1); at exactly +15000 still cooling down (strict >);
    // 1ms later the next frame over threshold fires again (refresh,
    // so sightings 2 but still one DETECTED event).
    resetEngine(100000);
    sendDeauths(atk, 12, false);
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 1);
    g_fakeMillis = 104000; // window expired, cooldown active
    sendDeauths(atk, 12, false);
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 1);
    g_fakeMillis = 100000 + DEAUTH_COOLDOWN_MS; // exactly at boundary
    sendDeauths(atk, 12, false);                // fresh window, burst, still cooling down
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 1);
    g_fakeMillis = 100000 + DEAUTH_COOLDOWN_MS + 1;
    sendDeauths(atk, 1, false);
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 2);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);

    // CHARACTERIZES: only 8 sender slots. A 9th concurrent sender's
    // frames are silently dropped while all windows are fresh...
    resetEngine(100000);
    for (int i = 0; i < 8; i++) {
        uint8_t m[6] = {0x00, 0x00, 0x01, 0xDE, 0xAD, (uint8_t)(0x10 + i)};
        sendDeauths(m, 1, false);
    }
    sendDeauths(atk, 12, false);
    CHECK(findInStore(atk, DetectionType::DEAUTH) == nullptr);
    // ...but once those windows expire it can claim a slot and fire.
    g_fakeMillis = 100000 + DEAUTH_WINDOW_MS + 1;
    sendDeauths(atk, 12, false);
    CHECK(findInStore(atk, DetectionType::DEAUTH) != nullptr);

    // Cooldown survives slot pressure: a slot in cooldown is not stolen,
    // so the attacker cannot re-fire inside 15s.
    resetEngine(100000);
    sendDeauths(atk, 12, false); // fires at t=100000
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 1);
    g_fakeMillis = 104000;       // window expired, cooldown until 115000
    sendDeauths(atk2, 1, false); // gets its own slot; atk's is in cooldown
    sendDeauths(atk, 12, false); // still in cooldown, no re-fire
    CHECK_EQ(findInStore(atk, DetectionType::DEAUTH)->sightings, 1);
}

// ---- evil twin ----------------------------------------------------------------

static void testEvilTwin() {
    SECTION("engine: evil-twin rules");
    const uint8_t apA[6] = {0x00, 0x00, 0x01, 0x00, 0x00, 0x01};   // vendor 00:00:01
    const uint8_t apMesh[6] = {0x00, 0x00, 0x01, 0x00, 0x00, 0x02}; // same OUI
    const uint8_t apB[6] = {0x00, 0x00, 0x02, 0x00, 0x00, 0x01};   // vendor 00:00:02

    auto fresh = []() {
        apCount = 0;
        std::memset(aps, 0, sizeof(aps));
        g_fakeMillis = 100000;
    };

    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));  // first sighting: recorded, quiet
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));  // same BSSID again: quiet
    CHECK(!noteApBeacon(apA, "HomeWiFi", false)); // same BSSID, enc flip: quiet (updates record)
    CHECK(!noteApBeacon(apA, "OtherSSID", false)); // different SSID: quiet
    CHECK(!noteApBeacon(apA, "", false));          // hidden SSID: ignored

    // Mesh / second band: same OUI, different BSSID — quiet even if the
    // encryption posture differs.
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    CHECK(!noteApBeacon(apMesh, "HomeWiFi", true));
    CHECK(!noteApBeacon(apMesh, "HomeWiFi", false));

    // Different vendor, same posture: cannot call it — quiet.
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    CHECK(!noteApBeacon(apB, "HomeWiFi", true));
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", false));
    CHECK(!noteApBeacon(apB, "HomeWiFi", false));

    // Different vendor AND disagreeing encryption: flags, both ways.
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    CHECK(noteApBeacon(apB, "HomeWiFi", false));
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", false));
    CHECK(noteApBeacon(apB, "HomeWiFi", true));

    // SSID comparison is case-sensitive here (unlike signature SSIDs).
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    CHECK(!noteApBeacon(apB, "homewifi", false));

    // Quiet second BSSID is recorded; its own posture change is a config
    // change on a known AP, not a twin. A third vendor disagreeing flags.
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    CHECK(!noteApBeacon(apB, "HomeWiFi", true));
    CHECK_EQ(apCount, 2);
    CHECK(!noteApBeacon(apB, "HomeWiFi", false));
    CHECK_EQ(apCount, 2);

    // AP records expire after 10 min: a day-old posture no longer flags.
    fresh();
    CHECK(!noteApBeacon(apA, "HomeWiFi", true));
    g_fakeMillis = 100000 + 24u * 3600u * 1000u;
    CHECK(!noteApBeacon(apB, "HomeWiFi", false));

    // Capacity: 32 SSIDs; the 33rd replaces the stalest record.
    fresh();
    char ssid[16];
    for (int i = 0; i < 32; i++) {
        std::snprintf(ssid, sizeof(ssid), "Net%d", i);
        g_fakeMillis = 100000 + (uint32_t)i;
        CHECK(!noteApBeacon(apA, ssid, true));
    }
    CHECK_EQ(apCount, 32);
    g_fakeMillis = 200000;
    CHECK(!noteApBeacon(apA, "Net32", true)); // evicts Net0 (stalest)
    // Net0 forgotten: a would-be twin of it is now a first sighting.
    CHECK(!noteApBeacon(apB, "Net0", false));
    // Net32 remembered: its twin flags.
    CHECK(noteApBeacon(apB, "Net32", false));
}

// ---- WiFi observation processing ------------------------------------------------

static WifiObs wifiObs(const uint8_t mac[6], uint8_t kind, const char *ssid, bool flag,
                       int rssi = -60, uint8_t ch = 6) {
    WifiObs o = {};
    std::memcpy(o.mac, mac, 6);
    o.rssi = (int8_t)rssi;
    o.channel = ch;
    o.kind = kind;
    o.flag = flag;
    if (ssid) strlcpy(o.ssid, ssid, sizeof(o.ssid));
    return o;
}

static void testProcessWifiObs() {
    SECTION("engine: processWifiObs precedence");
    const uint8_t flockMac[6] = {0xB4, 0x1E, 0x52, 0, 0, 1}; // FLOCK HIGH OUI
    const uint8_t wyzeMac[6] = {0x2C, 0xAA, 0x8E, 0, 0, 1};  // CAMERA HIGH OUI
    const uint8_t plainMac[6] = {0x00, 0x00, 0x01, 0, 0, 1}; // unknown OUI

    // Beacon SSID signature beats OUI: Axon SSID from a Flock-OUI MAC
    // yields AXON only.
    resetEngine();
    processWifiObs(wifiObs(flockMac, 1, "AB2-123456", true));
    CHECK_EQ(store.size(), 1);
    CHECK(findInStore(flockMac, DetectionType::AXON) != nullptr);
    CHECK(findInStore(flockMac, DetectionType::FLOCK) == nullptr);
    CHECK_STR(findInStore(flockMac, DetectionType::AXON)->vendor, "Axon-Body2");
    CHECK_CONF(findInStore(flockMac, DetectionType::AXON)->conf, Confidence::HIGH_CONF);

    // Beacon with unknown SSID falls through to OUI.
    resetEngine();
    processWifiObs(wifiObs(wyzeMac, 1, "HomeWiFi", true));
    CHECK(findInStore(wyzeMac, DetectionType::CAMERA) != nullptr);
    CHECK_STR(findInStore(wyzeMac, DetectionType::CAMERA)->vendor, "Wyze");
    CHECK_STR(findInStore(wyzeMac, DetectionType::CAMERA)->name, "HomeWiFi");

    // Probe/data (kind 0): OUI only.
    resetEngine();
    processWifiObs(wifiObs(wyzeMac, 0, "", false));
    CHECK(findInStore(wyzeMac, DetectionType::CAMERA) != nullptr);
    processWifiObs(wifiObs(plainMac, 0, "", false));
    CHECK_EQ(store.size(), 1); // unknown OUI dropped

    // P2P camera SSID shape: CAMERA/MED even though lookupSsid also
    // matches it (vendor label differs by path — see below).
    resetEngine();
    processWifiObs(wifiObs(plainMac, 1, "ABCD-123456-ABCDE", false));
    const Detection *d = findInStore(plainMac, DetectionType::CAMERA);
    CHECK(d != nullptr);
    // lookupSsid matches the shape first, so this takes the SSID path:
    // confidenceFor(CAMERA)=HIGH and vendor "P2P-Cam", making the
    // explicit isP2pCamSsid MED branch below it unreachable.
    // CHARACTERIZES that dead branch.
    CHECK_CONF(d->conf, Confidence::HIGH_CONF);
    CHECK_STR(d->vendor, "P2P-Cam");

    // Bare "Flock" SSID: FLOCK/HIGH, vendor null (ssidVendorName gap).
    resetEngine();
    processWifiObs(wifiObs(plainMac, 1, "Flock", true));
    d = findInStore(plainMac, DetectionType::FLOCK);
    CHECK(d != nullptr);
    CHECK_CONF(d->conf, Confidence::HIGH_CONF);
    CHECK(d->vendor == nullptr);

    // Pwnagotchi beacon (kind 3): HACKER/HIGH regardless of OUI/SSID.
    resetEngine();
    processWifiObs(wifiObs(plainMac, 3, "rex", false));
    d = findInStore(plainMac, DetectionType::HACKER);
    CHECK(d != nullptr);
    CHECK_CONF(d->conf, Confidence::HIGH_CONF);
    CHECK_STR(d->vendor, "Pwnagotchi");
    CHECK_STR(d->name, "rex");

    // Evil twin through the full path: encrypted AP, then open AP with
    // same SSID from another vendor. Twin row is EVILTWIN/HIGH; the
    // second AP itself matches no signature.
    resetEngine();
    const uint8_t apA[6] = {0x00, 0x00, 0x01, 0, 0, 1};
    const uint8_t apB[6] = {0x00, 0x00, 0x02, 0, 0, 1};
    processWifiObs(wifiObs(apA, 1, "HomeWiFi", true));
    CHECK_EQ(store.size(), 0);
    processWifiObs(wifiObs(apB, 1, "HomeWiFi", false));
    d = findInStore(apB, DetectionType::EVILTWIN);
    CHECK(d != nullptr);
    CHECK_CONF(d->conf, Confidence::HIGH_CONF);
    CHECK_STR(d->vendor, "Evil twin?");
    CHECK_STR(d->name, "HomeWiFi");
    // Mesh repeat (same OUI as apA, open): no twin.
    const uint8_t apMesh[6] = {0x00, 0x00, 0x01, 0, 0, 2};
    processWifiObs(wifiObs(apMesh, 1, "HomeWiFi", false));
    CHECK(findInStore(apMesh, DetectionType::EVILTWIN) == nullptr);

    // Deauth kind routes to the flood tracker, not signature matching.
    resetEngine();
    for (int i = 0; i < 12; i++) processWifiObs(deauthObs(flockMac, false));
    CHECK(findInStore(flockMac, DetectionType::DEAUTH) != nullptr);
    CHECK(findInStore(flockMac, DetectionType::FLOCK) == nullptr);
}

// ---- WiFi promiscuous callback frame parsing -------------------------------------

static wifi_promiscuous_pkt_t mkFrame(uint8_t fc0, const uint8_t addr1[6],
                                      const uint8_t addr2[6], const uint8_t addr3[6],
                                      uint16_t len) {
    wifi_promiscuous_pkt_t pkt = {};
    pkt.rx_ctrl.rssi = -55;
    pkt.rx_ctrl.channel = 6;
    pkt.rx_ctrl.sig_len = len;
    pkt.payload[0] = fc0;
    std::memcpy(pkt.payload + 4, addr1, 6);
    std::memcpy(pkt.payload + 10, addr2, 6);
    std::memcpy(pkt.payload + 16, addr3, 6);
    return pkt;
}
static bool popWifiObs(WifiObs &out) { return xQueueReceive(wifiQ, &out, 0) == pdTRUE; }

static void testWifiRxCb() {
    SECTION("engine: wifiRxCb frame parsing");
    resetEngine();
    const uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    const uint8_t bssid[6] = {0x00, 0x00, 0x01, 0, 0, 1};
    const uint8_t sta[6] = {0x00, 0x00, 0x02, 0, 0, 1};
    WifiObs o;

    // Beacon: BSSID from addr3, SSID from first IE, privacy bit = encrypted.
    auto beacon = mkFrame(0x80, bcast, bssid, bssid, 38 + 8);
    beacon.payload[34] = 0x10; // privacy
    beacon.payload[36] = 0x00; // SSID IE
    beacon.payload[37] = 8;
    std::memcpy(beacon.payload + 38, "HomeWiFi", 8);
    wifiRxCb(&beacon, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 1);
    CHECK(macEq(o.mac, bssid));
    CHECK(o.flag); // encrypted
    CHECK_STR(o.ssid, "HomeWiFi");
    CHECK_EQ(o.rssi, -55);
    CHECK_EQ(o.channel, 6);

    // Open beacon, hidden SSID (zero-length IE).
    auto hidden = mkFrame(0x80, bcast, bssid, bssid, 38);
    hidden.payload[36] = 0x00;
    hidden.payload[37] = 0;
    wifiRxCb(&hidden, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK(!o.flag);
    CHECK_STR(o.ssid, "");

    // Oversized SSID IE length is clamped to 32.
    auto big = mkFrame(0x80, bcast, bssid, bssid, 38 + 40);
    big.payload[36] = 0x00;
    big.payload[37] = 40;
    std::memset(big.payload + 38, 'A', 40);
    wifiRxCb(&big, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(std::strlen(o.ssid), 32);

    // Deauth to broadcast vs unicast; sender is addr2.
    auto deauthB = mkFrame(0xC0, bcast, sta, bssid, 26);
    wifiRxCb(&deauthB, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 2);
    CHECK(o.flag);
    CHECK(macEq(o.mac, sta));
    auto deauthU = mkFrame(0xC0, bssid, sta, bssid, 26);
    wifiRxCb(&deauthU, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK(!o.flag);
    auto disassoc = mkFrame(0xA0, bcast, sta, bssid, 26);
    wifiRxCb(&disassoc, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 2);

    // Probe request and data frames: kind 0, addr2.
    auto probe = mkFrame(0x40, bcast, sta, bcast, 24);
    wifiRxCb(&probe, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 0);
    CHECK(macEq(o.mac, sta));
    auto data = mkFrame(0x08, bssid, sta, bssid, 40);
    wifiRxCb(&data, WIFI_PKT_DATA);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 0);
    CHECK(macEq(o.mac, sta));

    // Other management subtypes (e.g. association request 0x00) ignored;
    // short frames dropped.
    auto assoc = mkFrame(0x00, bssid, sta, bssid, 40);
    wifiRxCb(&assoc, WIFI_PKT_MGMT);
    CHECK(!popWifiObs(o));
    auto shorty = mkFrame(0x80, bcast, bssid, bssid, 23);
    wifiRxCb(&shorty, WIFI_PKT_MGMT);
    CHECK(!popWifiObs(o));

    // Pwnagotchi beacon: kind 3, MAC switches to addr2, name extracted.
    const char *json = "{\"name\":\"rex\",\"pwnd_tot\":42}";
    auto pwn = mkFrame(0x80, bcast, sta, bssid, (uint16_t)(36 + std::strlen(json)));
    std::memcpy(pwn.payload + 36, json, std::strlen(json));
    wifiRxCb(&pwn, WIFI_PKT_MGMT);
    CHECK(popWifiObs(o));
    CHECK_EQ(o.kind, 3);
    CHECK(macEq(o.mac, sta));
    CHECK_STR(o.ssid, "rex");
}

// ---- BLE callback matching precedence ---------------------------------------------

static void testBleMatching() {
    SECTION("engine: BLE advert matching (NimBLE callback)");
    Detection d;
    const uint8_t tagMac[6] = {0xC0, 0x11, 0x22, 0x33, 0x44, 0x55}; // random static (top bits 11)
    const uint8_t pubMac[6] = {0x00, 0x11, 0x22, 0x33, 0x44, 0x55}; // public address

    // AirTag separated frame: AIRTAG/MED, vendor Apple, MAC in printed
    // order (callback flips NimBLE's LSB-first storage).
    resetEngine();
    auto airtag = concat({ad(0x01, {0x06}), mfgAd(0x004C, {0x12, 0x19, 0x10, 0xAA, 0xBB, 0xCC})});
    CHECK(runBle(tagMac, -62, airtag, d));
    CHECK_TYPE(d.type, DetectionType::AIRTAG);
    CHECK_CONF(d.conf, Confidence::MED_CONF);
    CHECK_STR(d.vendor, "Apple");
    CHECK(macEq(d.mac, tagMac));
    CHECK(d.ble);
    CHECK_EQ(d.rssi, -62);
    CHECK_EQ(d.channel, 0);

    // Same payload from a public (non-random-static) address: rejected —
    // Find My tags rotate random static addresses.
    resetEngine();
    CHECK(!runBle(pubMac, -62, airtag, d));
    // ...unless it is the pairing block (unpaired tag).
    auto pairing = mfgAd(0x004C, {0x07, 0x19, 0x05, 0x00, 0x55, 0x10, 0x00});
    CHECK(runBle(pubMac, -62, pairing, d));
    CHECK_TYPE(d.type, DetectionType::AIRTAG);

    // Apple mfg data that is not Find My: iBeacon and HomePod get their
    // own types; generic Continuity matches nothing.
    resetEngine();
    std::vector<uint8_t> ib = {0x02, 0x15};
    for (int i = 0; i < 21; i++) ib.push_back((uint8_t)i);
    CHECK(runBle(pubMac, -70, mfgAd(0x004C, ib), d));
    CHECK_TYPE(d.type, DetectionType::IBEACON);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "iBeacon");

    auto homepod = mfgAd(0x004C, {0x08, 0x07, 0xAA, 0xBB, 0x01, 0x02, 0x00, 0x07, 0x55});
    CHECK(runBle(pubMac, -70, homepod, d));
    CHECK_TYPE(d.type, DetectionType::LISTENER);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF); // upgraded from base MED
    CHECK_STR(d.vendor, "HomePod");

    auto genericApple = mfgAd(0x004C, {0x10, 0x05, 0x01, 0x02, 0x03, 0x04, 0x05});
    CHECK(!runBle(pubMac, -70, genericApple, d));

    // AirPods pairing block: not an AirTag, matches nothing else.
    auto airpods = mfgAd(0x004C, {0x07, 0x19, 0x01, 0x0E, 0x20, 0x00, 0x00});
    CHECK(!runBle(tagMac, -70, airpods, d));

    // Manufacturer ID matches: Flock supplier HIGH, Meta MED, Axon HIGH.
    resetEngine();
    CHECK(runBle(pubMac, -70, mfgAd(0x09C8, {0x01, 0x02}), d));
    CHECK_TYPE(d.type, DetectionType::FLOCK);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "Flock-BLE");
    CHECK(runBle(pubMac, -70, mfgAd(0x01AB, {0x01}), d));
    CHECK_TYPE(d.type, DetectionType::META);
    CHECK_CONF(d.conf, Confidence::MED_CONF);
    CHECK(runBle(pubMac, -70, mfgAd(0x034D, {0x01}), d));
    CHECK_TYPE(d.type, DetectionType::AXON);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);

    // Precedence: manufacturer data beats advertised name.
    auto metaFlipper = concat({mfgAd(0x01AB, {0x01}), nameAd("Flipper Rex")});
    CHECK(runBle(pubMac, -70, metaFlipper, d));
    CHECK_TYPE(d.type, DetectionType::META);
    CHECK_STR(d.name, "Flipper Rex"); // name still recorded

    // Axon BWC tag anywhere in the advert.
    resetEngine();
    auto bwc = ad(0x21, {'B', 'W', 'C', 'D', 'E', 'V', 'I', 'C', 'E', 0x00});
    CHECK(runBle(pubMac, -70, bwc, d));
    CHECK_TYPE(d.type, DetectionType::AXON);
    CHECK_STR(d.vendor, "Axon-BWC");

    // Google Find Hub: FMDN frame types only; Eddystone does not match,
    // and FEAA in the UUID list is explicitly skipped.
    auto fmdn = serviceDataAd(0xFEAA, {0x40, 0x01});
    CHECK(runBle(pubMac, -70, fmdn, d));
    CHECK_TYPE(d.type, DetectionType::GOOGLE_TAG);
    CHECK_CONF(d.conf, Confidence::MED_CONF);
    CHECK_STR(d.vendor, "FindHub");
    CHECK(!runBle(pubMac, -70, serviceDataAd(0xFEAA, {0x00, 0xEE}), d));
    CHECK(!runBle(pubMac, -70, uuidListAd(0xFEAA), d));

    // Service-data UUID: Tile HIGH; beats name matching.
    resetEngine();
    CHECK(runBle(pubMac, -70, concat({serviceDataAd(0xFEED), nameAd("Flipper Rex")}), d));
    CHECK_TYPE(d.type, DetectionType::TILE);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "Tile");
    // Truncated OpenDroneID service data matches nothing; a full
    // message decodes in testRemoteId. UUID-list form still matches.
    CHECK(!runBle(pubMac, -70, serviceDataAd(0xFFFA, {0x0D}), d));
    CHECK(runBle(pubMac, -70, uuidListAd(0xFFFA), d));
    CHECK_TYPE(d.type, DetectionType::DRONE);
    CHECK_CONF(d.conf, Confidence::MED_CONF);
    CHECK_STR(d.vendor, "DroneID");

    // 16-bit UUID list: Flipper exact signature is HACKER/HIGH...
    CHECK(runBle(pubMac, -70, uuidListAd(0x3082), d));
    CHECK_TYPE(d.type, DetectionType::HACKER);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "Flipper");
    // ...incomplete-list AD type (0x02) works too.
    CHECK(runBle(pubMac, -70, uuidListAd(0xFD5A, 0x02), d));
    CHECK_TYPE(d.type, DetectionType::SAMSUNG_TAG);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    // Ray-Ban Meta UUID keeps its specific label.
    CHECK(runBle(pubMac, -70, uuidListAd(0xFD5F), d));
    CHECK_TYPE(d.type, DetectionType::META);
    CHECK_STR(d.vendor, "RayBanMeta");

    // 128-bit UUIDs: Flock accessory, HeyCyan glasses, WardriveESP.
    resetEngine();
    const uint8_t flockUuid[16] = {0xE8, 0xCC, 0xBB, 0x38, 0x95, 0x32, 0x46, 0xA8,
                                   0x9F, 0xE5, 0x18, 0x14, 0xDF, 0x17, 0x2E, 0x6F};
    CHECK(runBle(pubMac, -70, uuid128Ad(flockUuid), d));
    CHECK_TYPE(d.type, DetectionType::FLOCK);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "Flock-BLE");
    const uint8_t heyCyan[16] = {0x79, 0x05, 0xFF, 0xF0, 0xB5, 0xCE, 0x4E, 0x99,
                                 0xA4, 0x0F, 0x4B, 0x1E, 0x12, 0x2D, 0x00, 0xD0};
    CHECK(runBle(pubMac, -70, uuid128Ad(heyCyan), d));
    CHECK_TYPE(d.type, DetectionType::META);
    CHECK_STR(d.vendor, "HeyCyan");
    const uint8_t wardrive[16] = {0x47, 0x68, 0x6F, 0x73, 0x74, 0x45, 0x53, 0x50,
                                  0x42, 0x72, 0x69, 0x64, 0x67, 0x65, 0x53, 0x76};
    CHECK(runBle(pubMac, -70, uuid128Ad(wardrive), d));
    CHECK_TYPE(d.type, DetectionType::HACKER);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "WardriveESP");

    // Name-only matches are graded down where the code remembers to:
    // Flipper name MED (vs HIGH by UUID), bare-serial Flock LOW...
    resetEngine();
    CHECK(runBle(pubMac, -70, nameAd("Flipper Rex"), d));
    CHECK_TYPE(d.type, DetectionType::HACKER);
    CHECK_CONF(d.conf, Confidence::MED_CONF);
    CHECK(runBle(pubMac, -70, nameAd("1234567890"), d));
    CHECK_TYPE(d.type, DetectionType::FLOCK);
    CHECK_CONF(d.conf, Confidence::LOW_CONF);
    // CHARACTERIZES: but an "FS-<hex>" name (also just a string) keeps
    // confidenceFor(FLOCK)=HIGH — only the bare-serial name is graded down.
    CHECK(runBle(pubMac, -70, nameAd("FS-BEC46A"), d));
    CHECK_TYPE(d.type, DetectionType::FLOCK);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK(runBle(pubMac, -70, nameAd("HC-05"), d));
    CHECK_TYPE(d.type, DetectionType::SKIMMER);
    // Shortened local name (0x08) is used when no complete name present.
    CHECK(runBle(pubMac, -70, nameAd("Flipper Rex", 0x08), d));
    CHECK_TYPE(d.type, DetectionType::HACKER);

    // Nothing matches: dropped, nothing queued.
    CHECK(!runBle(pubMac, -70, concat({ad(0x01, {0x06}), nameAd("Living Room TV")}), d));
    CHECK(!runBle(pubMac, -70, {}, d));

    // End-to-end: queued BLE detection upserts into the store.
    resetEngine();
    CHECK(runBle(tagMac, -62, airtag, d));
    upsert(d);
    CHECK(findInStore(tagMac, DetectionType::AIRTAG) != nullptr);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);
}

static void testAdHelpers() {
    SECTION("engine: adFind/adCopyName/uuid128Matches");
    auto payload = concat({ad(0x01, {0x06}), nameAd("Hello"), mfgAd(0x004C, {0x12})});
    size_t n = 0;
    const uint8_t *v = adFind(payload.data(), payload.size(), 0x09, &n);
    CHECK(v != nullptr);
    CHECK_EQ(n, 5);
    CHECK(std::memcmp(v, "Hello", 5) == 0);
    CHECK(adFind(payload.data(), payload.size(), 0x16, &n) == nullptr);
    CHECK_EQ(n, 0);
    // Malformed AD (length overrun / zero length) stops the walk safely.
    const uint8_t bad[] = {0x10, 0x09, 'x'};
    CHECK(adFind(bad, sizeof(bad), 0x09, &n) == nullptr);
    const uint8_t zero[] = {0x00, 0x09, 'x'};
    CHECK(adFind(zero, sizeof(zero), 0x09, &n) == nullptr);

    char name[33];
    adCopyName(payload.data(), payload.size(), name, sizeof(name));
    CHECK_STR(name, "Hello");
    auto longName = nameAd("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"); // 36 chars
    adCopyName(longName.data(), longName.size(), name, sizeof(name));
    CHECK_EQ(std::strlen(name), 32); // truncated to fit, NUL-terminated
    auto noName = ad(0x01, {0x06});
    adCopyName(noName.data(), noName.size(), name, sizeof(name));
    CHECK_STR(name, "");

    // uuid128Matches expects little-endian (on-air) byte order.
    const uint8_t canonical[16] = {0xE8, 0xCC, 0xBB, 0x38, 0x95, 0x32, 0x46, 0xA8,
                                   0x9F, 0xE5, 0x18, 0x14, 0xDF, 0x17, 0x2E, 0x6F};
    uint8_t le[16];
    for (int i = 0; i < 16; i++) le[i] = canonical[15 - i];
    CHECK(uuid128Matches(le, "e8ccbb38-9532-46a8-9fe5-1814df172e6f"));
    CHECK(!uuid128Matches(canonical, "e8ccbb38-9532-46a8-9fe5-1814df172e6f"));
    CHECK(!uuid128Matches(le, "e8ccbb38-9532-46a8-9fe5-1814df172e6e"));
}

// ---- Remote ID (ASTM F3411 / OpenDroneID) --------------------------------------
// Basic/Location/System vectors are the reference encoder's output
// (opendroneid-core-c): serial 1581F5FKD229400QZ0F7, airborne at
// 40.7484405,-73.9856644 heading 215 speed 6.25, operator live at
// 40.7479,-73.9862 alt 12.5 m.
static std::vector<uint8_t> hexBytes(const char *hex) {
    std::vector<uint8_t> out;
    for (size_t i = 0; hex[i] && hex[i + 1]; i += 2) {
        auto v = [](char c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; };
        out.push_back((uint8_t)(v(hex[i]) * 16 + v(hex[i + 1])));
    }
    return out;
}
static const char *RID_BASIC = "0212313538314635464b44323239343030515a304637000000";
static const char *RID_LOC = "12222319fdf5b74918fcaee6d3c108bc084b080000a7470000";
static const char *RID_SYS = "4201d8a24918109ae6d30100000000000000e9078085b50d00";
static std::vector<uint8_t> ridPack() {
    std::vector<uint8_t> pack = {0xF2, 25, 5};
    for (const char *h : {RID_BASIC, RID_LOC, RID_SYS}) {
        auto m = hexBytes(h);
        pack.insert(pack.end(), m.begin(), m.end());
    }
    // Self ID (type 3): description type 0 + text.
    std::vector<uint8_t> self(25, 0);
    self[0] = 0x32;
    std::memcpy(self.data() + 2, "survey flight", 13);
    pack.insert(pack.end(), self.begin(), self.end());
    // Operator ID (type 5).
    std::vector<uint8_t> op(25, 0);
    op[0] = 0x52;
    std::memcpy(op.data() + 2, "FA3OPERATOR1", 12);
    pack.insert(pack.end(), op.begin(), op.end());
    return pack;
}
#define CHECK_NEAR(actual, expected, eps)                                        \
    do {                                                                         \
        g_checks++;                                                              \
        double a_ = (actual), e_ = (expected);                                   \
        if (a_ < e_ - (eps) || a_ > e_ + (eps)) {                                \
            g_failures++;                                                        \
            std::printf("FAIL [%s] %s:%d: %s == %f, expected %f\n", g_section,   \
                        __FILE__, __LINE__, #actual, a_, e_);                    \
        }                                                                        \
    } while (0)

static void testRemoteId() {
    SECTION("remote id: message + pack decoding");
    RemoteIdInfo r;
    auto basic = hexBytes(RID_BASIC);
    CHECK(parseRemoteIdMessages(basic.data(), basic.size(), r));
    CHECK(r.valid && r.hasBasic);
    CHECK_STR(r.uasId, "1581F5FKD229400QZ0F7");
    CHECK_EQ(r.idType, 1); // serial
    CHECK_EQ(r.uaType, 2); // multirotor

    auto pack = ridPack();
    RemoteIdInfo p;
    CHECK(parseRemoteIdMessages(pack.data(), pack.size(), p));
    CHECK(p.hasBasic && p.hasLocation && p.hasSystem && p.hasSelfId && p.hasOperatorId);
    CHECK_EQ(p.status, 2); // airborne
    CHECK_EQ(p.latE7, 407484405);
    CHECK_EQ(p.lonE7, -739856644);
    CHECK_NEAR(p.altitudeM, 118.0, 0.01);
    CHECK_NEAR(p.heightM, 61.5, 0.01);
    CHECK_EQ(p.headingDeg, 215);
    CHECK_NEAR(p.speedMs, 6.25, 0.01);
    CHECK_NEAR(p.vspeedMs, -1.5, 0.01);
    CHECK_NEAR(p.timestampSec, 1834.3, 0.01);
    CHECK_EQ(p.opLocType, 1); // live operator
    CHECK_EQ(p.opLatE7, 407479000);
    CHECK_EQ(p.opLonE7, -739862000);
    CHECK_NEAR(p.opAltitudeM, 12.5, 0.01);
    CHECK(p.systemTimestamp > 0);
    CHECK_STR(p.selfId, "survey flight");
    CHECK_STR(p.operatorId, "FA3OPERATOR1");

    // Invalid / truncated rejection.
    RemoteIdInfo bad;
    CHECK(!parseRemoteIdMessages(basic.data(), 24, bad));       // truncated
    CHECK(!parseRemoteIdMessages(nullptr, 25, bad));
    auto badVer = basic; badVer[0] = 0x0F;                      // version 15
    CHECK(!parseRemoteIdMessages(badVer.data(), badVer.size(), bad));
    auto badPack = pack; badPack[2] = 9;                        // count overruns
    CHECK(!parseRemoteIdMessages(badPack.data(), badPack.size(), bad));
    auto badSize = pack; badSize[1] = 24;                       // single size != 25
    CHECK(!parseRemoteIdMessages(badSize.data(), badSize.size(), bad));
    auto badLat = hexBytes(RID_LOC);
    badLat[8] = 0x7F;                                           // latitude way out of range
    CHECK(!parseRemoteIdMessages(badLat.data(), badLat.size(), bad));
    auto auth = std::vector<uint8_t>(25, 0); auth[0] = 0x22;   // auth: skipped
    CHECK(!parseRemoteIdMessages(auth.data(), auth.size(), bad));
    CHECK(!bad.valid);

    SECTION("remote id: BLE / beacon / NAN extraction");
    // BLE service data 0xFFFA + app code + counter + pack. Legacy adv
    // carries one message; extended carries the pack — both must work.
    std::vector<uint8_t> bleRest = {0x0D, 0x07};
    bleRest.insert(bleRest.end(), pack.begin(), pack.end());
    auto bleAd = concat({ad(0x01, {0x06}), serviceDataAd(0xFFFA, bleRest)});
    RemoteIdInfo br;
    CHECK(extractBleRemoteId(bleAd.data(), bleAd.size(), br));
    CHECK_STR(br.source, "ble");
    CHECK_STR(br.uasId, "1581F5FKD229400QZ0F7");
    CHECK(br.hasLocation && br.hasSystem);
    auto bleSingle = serviceDataAd(0xFFFA, concat({{0x0D, 0x00}, basic}));
    RemoteIdInfo bs;
    CHECK(extractBleRemoteId(bleSingle.data(), bleSingle.size(), bs));
    CHECK(bs.hasBasic && !bs.hasLocation);
    auto bleBad = serviceDataAd(0xFFFA, {0x0E, 0x00}); // wrong app code
    RemoteIdInfo bb;
    CHECK(!extractBleRemoteId(bleBad.data(), bleBad.size(), bb));

    // WiFi beacon vendor IE FA:0B:BC type 0x0D.
    std::vector<uint8_t> frame(36, 0);
    frame[0] = 0x80;
    auto addIe = [&](uint8_t id, const std::vector<uint8_t> &v) {
        frame.push_back(id);
        frame.push_back((uint8_t)v.size());
        frame.insert(frame.end(), v.begin(), v.end());
    };
    addIe(0x00, {'D', 'r', 'o', 'n', 'e'});
    std::vector<uint8_t> vsie = {0xFA, 0x0B, 0xBC, 0x0D, 0x2A};
    vsie.insert(vsie.end(), pack.begin(), pack.end());
    // Vendor IE length is one byte: a 5-message pack (128B) fits.
    addIe(0xDD, vsie);
    RemoteIdInfo wr;
    CHECK(extractWifiBeaconRemoteId(frame.data(), frame.size(), wr));
    CHECK_STR(wr.source, "wifi-beacon");
    CHECK_STR(wr.uasId, "1581F5FKD229400QZ0F7");
    CHECK_EQ(wr.latE7, 407484405);
    // Wrong OUI: no decode.
    auto frame2 = frame;
    frame2[36 + 2 + 5 + 2] = 0x00; // first OUI byte of the vendor IE value
    RemoteIdInfo w2;
    CHECK(!extractWifiBeaconRemoteId(frame2.data(), frame2.size(), w2));

    // WiFi NAN public action frame.
    std::vector<uint8_t> nan(24, 0);
    nan[0] = 0xD0; // action subtype
    const uint8_t nanDst[6] = {0x51, 0x6F, 0x9A, 0x01, 0x00, 0x00};
    std::memcpy(nan.data() + 4, nanDst, 6);
    std::vector<uint8_t> nanBody = {0x04, 0x09, 0x50, 0x6F, 0x9A, 0x13,
                                    0x03, 0x00, 0x00, // SDA id + length placeholder
                                    0x88, 0x69, 0x19, 0x9D, 0x92, 0x09,
                                    0x01, 0x00, 0x00, 0x00};
    nanBody.push_back(0x0D);
    nanBody.push_back(0x11); // counter
    nanBody.insert(nanBody.end(), pack.begin(), pack.end());
    nan.insert(nan.end(), nanBody.begin(), nanBody.end());
    RemoteIdInfo nr;
    CHECK(extractWifiNanRemoteId(nan.data(), nan.size(), nr));
    CHECK_STR(nr.source, "wifi-nan");
    CHECK_STR(nr.uasId, "1581F5FKD229400QZ0F7");
    CHECK(nr.hasLocation);
    auto nanBad = nan;
    nanBad[24] = 0x7F; // not public category
    RemoteIdInfo nb;
    CHECK(!extractWifiNanRemoteId(nanBad.data(), nanBad.size(), nb));

    SECTION("remote id: detector integration, dedupe by UAS ID, JSON");
    resetEngine();
    Detection d;
    const uint8_t droneMac1[6] = {0x60, 0x60, 0x1F, 0x0A, 0x0B, 0x0C};
    CHECK(runBle(droneMac1, -70, bleAd, d));
    CHECK_TYPE(d.type, DetectionType::DRONE);
    CHECK_CONF(d.conf, Confidence::HIGH_CONF);
    CHECK_STR(d.vendor, "RemoteID");
    CHECK(d.rid.valid);
    upsert(d);
    CHECK_EQ(store.size(), 1);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 1);
    // Same drone, rotated BLE address, moved: one entry, MAC updated,
    // enriched update event after the 1s throttle window.
    const uint8_t droneMac2[6] = {0x5C, 0xE5, 0x0C, 0x1A, 0x2B, 0x3C};
    Detection d2;
    CHECK(runBle(droneMac2, -65, bleAd, d2));
    d2.rid.latE7 += 10000; // moved ~111 m
    g_fakeMillis += 1500;
    upsert(d2);
    CHECK_EQ(store.size(), 1);
    CHECK(macEq(store[0].mac, droneMac2));
    CHECK_EQ(store[0].rid.latE7, 407484405 + 10000);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 2);
    // Immediate re-sighting inside throttle: no extra event.
    upsert(d2);
    CHECK_EQ(countEvents(DetectorEvent::DETECTED), 2);
    // JSON carries the rid object, backward-compatible fields intact.
    std::string j = DetectorEngine::detectionJson(store[0]).c_str();
    CHECK(j.find("\"type\":\"DRONE\"") != std::string::npos);
    CHECK(j.find("\"rid\":{") != std::string::npos);
    CHECK(j.find("\"id\":\"1581F5FKD229400QZ0F7\"") != std::string::npos);
    CHECK(j.find("\"lat\":40.7494405") != std::string::npos);
    CHECK(j.find("\"opLat\":40.7479000") != std::string::npos);
    CHECK(j.find("\"operatorId\":\"FA3OPERATOR1\"") != std::string::npos);
    CHECK(j.find("\"source\":\"ble\"") != std::string::npos);
    // Non-drone JSON has no rid key.
    Detection plain = mkDet(droneMac1, DetectionType::FLOCK, Confidence::HIGH_CONF, -50);
    CHECK(std::string(DetectorEngine::detectionJson(plain).c_str()).find("rid") == std::string::npos);
    // Hunt follows the latest address.
    DetectorEngine::instance().hunt(droneMac2);
    noteHunt(droneMac2, -60);
    CHECK(huntSeen);
    // Expiry still applies.
    g_fakeMillis += 61000;
    expireStale();
    CHECK_EQ(store.size(), 0);
    CHECK_EQ(countEvents(DetectorEvent::LOST), 1);
}


// ---- lifecycle: start()/stop() radio bring-up and teardown ---------------
// The real task loop is not scheduled here; creation/deletion/suspension are
// stubbed and counted, and the parked-task path is driven directly.

static void resetLifecycle() {
    g_wifiInitCalls = g_wifiStartCalls = g_wifiStopCalls = g_wifiDeinitCalls = 0;
    g_wifiInitResult = ESP_OK;
    g_wifiStartResult = ESP_OK;
    g_bleInitCalls = g_bleDeinitCalls = 0;
    g_bleInitResult = true;
    g_scanStartCalls = g_scanStopCalls = 0;
    g_scanStartResult = true;
    g_taskCreateCalls = g_taskCreateWithCapsCalls = 0;
    g_taskDeleteCalls = g_taskDeleteWithCapsCalls = 0;
    g_taskSuspendCalls = 0;
    g_taskCreateResult = pdPASS;
    g_taskCreateWithCapsResult = pdPASS;
    g_psramFound = true;
    g_randomScanAddrCalls = g_restorePublicAddrCalls = 0;
    wifiUp = false;
    bleUp = false;
    g_coexistFits = true;
    detectorTask = nullptr;
    detectorTaskPsram = false;
    taskRun = false;
    taskExited = false;
    // Like the board: the detector task parks itself while stop() waits for it.
    g_onTaskDelay = [] {
        if (detectorTask && !taskRun && !taskExited) detectorTaskFn(nullptr);
    };
}

static void testLifecycleStartStop() {
    SECTION("lifecycle: BLE before WiFi, trimmed WiFi config, PSRAM task; stop deinits all");
    resetEngine();
    resetLifecycle();
    DetectorEngine &e = DetectorEngine::instance();
    CHECK(e.start());
    CHECK(e.running());
    CHECK_EQ(g_bleInitCalls, 1);
    CHECK_EQ(g_wifiInitCalls, 1);
    CHECK_EQ(g_scanStartCalls, 1);
    CHECK_EQ(g_randomScanAddrCalls, 1); // scan uses the per-boot random address
    CHECK_EQ(g_lastWifiConfig.dynamic_rx_buf_num, 6);
    CHECK_EQ(g_lastWifiConfig.static_tx_buf_num, 2);
    CHECK_EQ(g_lastWifiConfig.mgmt_sbuf_num, 6);
    CHECK_EQ(g_taskCreateWithCapsCalls, 1);
    CHECK_EQ(g_taskCreateCalls, 0);
    CHECK(store.capacity() >= MAX_DETECTIONS);
    // Long-lived queues must leave the internal DMA pool: recreate them the
    // way a fresh boot does and check the WithCaps path was used.
    delete wifiQ;
    delete bleQ;
    wifiQ = bleQ = nullptr;
    g_queueCreateWithCapsCalls = 0;
    CHECK(e.start()); // already running: only the queue branch runs
    CHECK_EQ(g_queueCreateWithCapsCalls, 2);
    // The task parks itself instead of self-deleting (WithCaps rule).
    taskRun = false;
    detectorTaskFn(nullptr);
    CHECK(taskExited);
    CHECK_EQ(g_taskSuspendCalls, 1);
    e.stop();
    CHECK(!e.running());
    CHECK_EQ(g_scanStopCalls, 1);
    CHECK_EQ(g_restorePublicAddrCalls, 1); // pairing features keep their identity
    CHECK_EQ(g_bleDeinitCalls, 1);
    CHECK_EQ(g_wifiStopCalls, 1);
    CHECK_EQ(g_wifiDeinitCalls, 1);
    CHECK_EQ(g_taskDeleteWithCapsCalls, 1);
    CHECK_EQ(g_taskDeleteCalls, 0);
    CHECK(detectorTask == nullptr);
    // stop() with nothing up must not deinit stacks owned elsewhere.
    e.stop();
    CHECK_EQ(g_bleDeinitCalls, 1);
    CHECK_EQ(g_wifiDeinitCalls, 1);
}

static void testLifecycleFailures() {
    DetectorEngine &e = DetectorEngine::instance();

    SECTION("lifecycle: WiFi init failure leaves the detector running on BLE");
    resetEngine();
    resetLifecycle();
    g_wifiInitResult = ESP_FAIL;
    CHECK(e.start());
    CHECK(e.running());
    CHECK(bleUp);
    CHECK(!wifiUp);
    CHECK_EQ(g_bleDeinitCalls, 0);
    CHECK_EQ(g_wifiDeinitCalls, 0); // never initialized
    e.stop();
    CHECK_EQ(g_bleDeinitCalls, 1);

    SECTION("lifecycle: WiFi start failure deinits the driver it initialized");
    resetEngine();
    resetLifecycle();
    g_wifiStartResult = ESP_FAIL;
    CHECK(e.start()); // BLE only
    CHECK_EQ(g_wifiStopCalls, 1);
    CHECK_EQ(g_wifiDeinitCalls, 1);
    CHECK_EQ(g_bleDeinitCalls, 0);
    e.stop();
    CHECK_EQ(g_wifiDeinitCalls, 1); // not torn down twice
    CHECK_EQ(g_bleDeinitCalls, 1);

    SECTION("lifecycle: neither radio starts, so the detector is not running");
    resetEngine();
    resetLifecycle();
    g_bleInitResult = false;
    g_wifiInitResult = ESP_FAIL;
    CHECK(!e.start());
    CHECK(!e.running());
    CHECK_EQ(g_taskCreateWithCapsCalls, 0);

    SECTION("lifecycle: BLE init failure is non-fatal, WiFi detector still runs");
    resetEngine();
    resetLifecycle();
    g_bleInitResult = false;
    CHECK(e.start());
    CHECK_EQ(g_wifiInitCalls, 1);
    CHECK_EQ(g_bleDeinitCalls, 0); // nothing initialized, nothing to tear down
    taskRun = false;
    detectorTaskFn(nullptr);
    e.stop();

    SECTION("lifecycle: BLE scan start failure deinits NimBLE");
    resetEngine();
    resetLifecycle();
    g_scanStartResult = false;
    CHECK(e.start()); // detector continues with WiFi only
    CHECK_EQ(g_scanStopCalls, 1);
    CHECK_EQ(g_bleDeinitCalls, 1);
    taskRun = false;
    detectorTaskFn(nullptr);
    e.stop();

    SECTION("lifecycle: task create failure stops radios and returns false");
    resetEngine();
    resetLifecycle();
    g_taskCreateWithCapsResult = pdFAIL;
    g_taskCreateResult = pdFAIL;
    CHECK(!e.start());
    CHECK(!e.running());
    CHECK_EQ(g_taskCreateWithCapsCalls, 1);
    CHECK_EQ(g_taskCreateCalls, 1); // internal-stack fallback tried
    CHECK_EQ(g_wifiDeinitCalls, 1);
    CHECK_EQ(g_bleDeinitCalls, 1);

    SECTION("lifecycle: a task stuck in a serial write is never deleted, only once it parks");
    resetEngine();
    resetLifecycle();
    CHECK(e.start());
    g_onTaskDelay = nullptr; // the task gets nowhere
    e.stop();
    CHECK(!e.running());
    CHECK_EQ(g_taskDeleteWithCapsCalls, 0);
    CHECK(detectorTask != nullptr);
    CHECK_EQ(g_wifiDeinitCalls, 1); // the radios still go down
    CHECK_EQ(g_bleDeinitCalls, 1);
    CHECK(!e.start()); // no second task next to it, and no radio left up
    CHECK(!e.running());
    CHECK_EQ(g_taskCreateWithCapsCalls, 1);
    CHECK_EQ(g_wifiInitCalls, 1);
    detectorTaskFn(nullptr); // it gets out of the write and parks
    CHECK(e.start());
    CHECK_EQ(g_taskDeleteWithCapsCalls, 1);
    CHECK_EQ(g_taskCreateWithCapsCalls, 2);
    CHECK(!taskExited);
    taskRun = false;
    detectorTaskFn(nullptr);
    e.stop();
    CHECK(detectorTask == nullptr);

    SECTION("lifecycle: no PSRAM uses the internal-stack task and plain delete");
    resetEngine();
    resetLifecycle();
    g_psramFound = false;
    CHECK(e.start());
    CHECK_EQ(g_taskCreateWithCapsCalls, 0);
    CHECK_EQ(g_taskCreateCalls, 1);
    taskRun = false;
    detectorTaskFn(nullptr);
    e.stop();
    CHECK_EQ(g_taskDeleteCalls, 1);
    CHECK_EQ(g_taskDeleteWithCapsCalls, 0);
}

// Which radio runs when both do not fit: the phone's open tab decides.
static void testRadioPick() {
    DetectorEngine &e = DetectorEngine::instance();

    SECTION("radio pick: both fit, so a pick changes nothing");
    resetEngine();
    resetLifecycle();
    CHECK(e.start());
    CHECK(e.pickRadio(RadioPick::BLE));
    CHECK(e.pickRadio(RadioPick::WIFI));
    CHECK(bleUp && wifiUp);
    CHECK_EQ(g_bleInitCalls, 1);
    CHECK_EQ(g_wifiInitCalls, 1);
    e.stop();

    SECTION("radio pick: one fits, only the picked radio starts, then swaps both ways");
    resetEngine();
    resetLifecycle();
    g_coexistFits = false;
    CHECK(e.pickRadio(RadioPick::WIFI)); // stopped: only remembered
    CHECK_EQ(g_wifiInitCalls, 0);
    CHECK(e.start());
    CHECK(wifiUp && !bleUp);
    CHECK_EQ(g_bleInitCalls, 0);
    CHECK(e.pickRadio(RadioPick::BLE));
    CHECK(bleUp && !wifiUp);
    CHECK(e.running());
    CHECK_EQ(g_wifiDeinitCalls, 1); // WiFi fully released before BLE came up
    CHECK_EQ(e.channel(), 0);
    CHECK(e.pickRadio(RadioPick::WIFI));
    CHECK(wifiUp && !bleUp);
    CHECK_EQ(g_bleDeinitCalls, 1);
    CHECK_EQ(g_taskCreateWithCapsCalls, 1); // same task throughout
    e.stop();

    SECTION("radio pick: a radio that will not start puts the old one back");
    resetEngine();
    resetLifecycle();
    g_coexistFits = false;
    CHECK(e.start());
    CHECK(wifiUp);
    g_bleInitResult = false;
    CHECK(!e.pickRadio(RadioPick::BLE));
    CHECK(wifiUp && !bleUp);
    CHECK(e.running());
    e.stop();
    g_bleInitResult = true;
    CHECK(e.start());
    CHECK(wifiUp && !bleUp); // the failed pick was not kept
    e.stop();

    SECTION("radio pick: neither radio comes back, so the detector stops");
    resetEngine();
    resetLifecycle();
    g_coexistFits = false;
    CHECK(e.start());
    g_bleInitResult = false;
    g_wifiInitResult = ESP_FAIL;
    CHECK(!e.pickRadio(RadioPick::BLE));
    CHECK(!e.running());
    CHECK(detectorTask == nullptr);
    resetLifecycle();
}

int main() {
    testOui();
    testTableInvariants();
    testUuidAndMfg();
    testBtNames();
    testSsids();
    testAirTagPayloads();
    testIBeaconHomePod();
    testFmdnServiceDataAxon();
    testConfidenceAndNames();
    testPwnagotchi();
    testUpsertDedupe();
    testRssiSmoothing();
    testExpiry();
    testConfidenceFilter();
    testEvictionAndSnapshotOrder();
    testMacAndJson();
    testHuntNote();
    testDeauth();
    testEvilTwin();
    testProcessWifiObs();
    testWifiRxCb();
    testBleMatching();
    testAdHelpers();
    testRemoteId();
    testLifecycleStartStop();
    testLifecycleFailures();
    testRadioPick();
    std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
    return g_failures ? 1 : 0;
}
