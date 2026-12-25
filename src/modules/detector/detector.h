// SquachWatch-style passive surveillance/tracker detector for Bruce.
//
// Signature tables are SquachWatch-CYD's (see signatures.h). The engine here
// is a fresh, smaller implementation written for Bruce: WiFi promiscuous
// sniffing + NimBLE BLE scanning, matched against those tables.
//
// The radio never serves the phone: data/control go over native USB CDC
// (see serial detector commands + webui-usb/index.html), so the detector
// always channel-hops 1-13 (~250ms dwell) while running. FIXED_CHANNEL
// exists only as a bench/debug option.
//
// The engine is UI-agnostic: consumers either poll snapshot() or register an
// event callback. Events fire from the detector task, never from the WiFi
// RX callback or NimBLE host task.
#pragma once

#include "detector_types.h"
#include "remote_id.h"
#include <Arduino.h>
#include <functional>
#include <vector>

struct Detection {
    uint8_t mac[6] = {0};
    DetectionType type = DetectionType::UNKNOWN;
    Confidence conf = Confidence::LOW_CONF;
    int8_t rssi = -127;      // smoothed
    int8_t rssiPeak = -127;
    uint8_t channel = 0;     // WiFi channel, 0 for BLE
    bool ble = false;
    char name[33] = {0};     // SSID or BLE name, may be empty
    const char *vendor = nullptr; // signature-table label, may be nullptr
    uint32_t firstSeenMs = 0;
    uint32_t lastSeenMs = 0;
    uint32_t sightings = 0;
    RemoteIdInfo rid;        // decoded Remote ID, valid only for DRONE
    uint32_t ridEmitMs = 0;  // last enriched-update event (throttle)
};

enum class DetectorMode : uint8_t { STOPPED, FIXED_CHANNEL, FULL_SCAN };
enum class DetectorEvent : uint8_t { DETECTED, LOST, HUNT_RSSI };
enum class RadioPick : uint8_t { WIFI, BLE };

// Radio state for the phone, read live from the drivers. owner names who is
// running them ("none" when nobody is).
String radioVerdictJson(const char *owner);

using DetectorEventCb = std::function<void(DetectorEvent ev, const Detection &d)>;

class DetectorEngine {
public:
    static DetectorEngine &instance();

    // Start/stop. start() while running switches mode. Default is the
    // normal mode: full channel-hop + BLE.
    bool start(DetectorMode mode = DetectorMode::FULL_SCAN, uint8_t fixedChannel = 6);
    void stop();
    // Both radios run whenever they fit. The pick only decides which one runs when
    // they do not. Returns false if the picked radio could not start; the previous
    // one is then back on (or the detector stopped, if that failed too).
    bool pickRadio(RadioPick pick);
    bool running() const { return _mode != DetectorMode::STOPPED; }
    DetectorMode mode() const { return _mode; }
    uint8_t channel() const { return _channel; }

    // Minimum confidence shown/stored. Default MED: LOW rows are shared
    // module-vendor OUIs and false-positive on ordinary dev boards.
    void setMinConfidence(Confidence c) { _minConf = c; }
    Confidence minConfidence() const { return _minConf; }

    // Opt-in extra categories (default off, so the surveillance-only list is
    // unchanged). On: unmatched WiFi beacons report as NETWORK and unmatched
    // WiFi clients (probe/data) as COMPUTER. Persist for the session; the page
    // syncs them from statusJson and toggles them with `detector report`.
    void setReportNetworks(bool b) { _reportNetworks = b; }
    void setReportComputers(bool b) { _reportComputers = b; }
    bool reportNetworks() const { return _reportNetworks; }
    bool reportComputers() const { return _reportComputers; }

    // Hunt: lock onto one MAC, HUNT_RSSI events at ~4Hz while it's heard.
    void hunt(const uint8_t mac[6]); // nullptr clears
    bool hunting() const { return _huntActive; }

    void clear();
    std::vector<Detection> snapshot() const; // thread-safe copy, newest first
    size_t count() const;

    void onEvent(DetectorEventCb cb) { _cb = cb; }
    const uint8_t *huntMac() const { return _huntMac; }
    void emit(DetectorEvent ev, const Detection &d) {
        if (_cb) _cb(ev, d);
    }

    // JSON helpers shared by serial commands and WebUI.
    String statusJson() const;
    String listJson() const;
    static String detectionJson(const Detection &d);
    static String macString(const uint8_t mac[6]);
    static bool parseMac(const String &s, uint8_t mac[6]);

private:
    DetectorEngine() = default;
    bool bringUpRadios();
    RadioPick _pick = RadioPick::WIFI;
    DetectorMode _mode = DetectorMode::STOPPED;
    Confidence _minConf = Confidence::MED_CONF;
    bool _reportNetworks = false;
    bool _reportComputers = false;
    volatile uint8_t _channel = 0;
    bool _huntActive = false;
    uint8_t _huntMac[6] = {0};
    DetectorEventCb _cb = nullptr;

    friend void detectorTaskFn(void *);
    friend struct DetectorInternals;
};

// Menu entry (screened boards; harmless on headless dummy-TFT builds).
void detectorMenu();
