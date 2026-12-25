// Detector types, trimmed from SquachWatch-CYD's include/state.h
// (skizzophrenic/SquachWatch-CYD, GPL-3.0). Only the pieces the signature
// tables and this module need: DetectionType, Confidence, and the type
// name table. SquachWatch's catalogue/dex/blackbox state is not ported.
#pragma once
#include <stdint.h>

enum class DetectionType : uint8_t {
    UNKNOWN = 0,
    FLOCK = 1,       // Flock Safety camera / sensor
    AXON = 2,        // Axon body camera / LE equipment
    META = 3,        // Ray-Ban Meta smart glasses
    SKIMMER = 4,     // HC-05/06/03 Bluetooth skimmer
    RAVEN = 5,       // Raven gunshot detector
    AIRTAG = 6,      // Apple AirTag / FindMy
    DRONE = 7,       // OpenDroneID drone
    ALPR = 8,        // Motorola / Vigilant ALPR
    CAMERA = 9,      // Generic camera (existing OUI list)
    SAMSUNG_TAG = 10,
    GOOGLE_TAG = 11,
    TILE = 12,
    RING = 13,
    DEAUTH = 14,     // WiFi deauth/disassoc flood -- rate-detected
    EVILTWIN = 15,   // One SSID beaconing from a second BSSID with a different OUI
    IBEACON = 16,
    HACKER = 17,     // Pentest hardware: Flipper Zero, Pwnagotchi, Pineapple, ESP deauthers
    LORAWAN = 18,    // Only reachable on boards with a LoRa radio; kept for table compat
    MINE = 19,       // SquachWatch "my alerts"; unused here, kept for table compat
    LISTENER = 20,   // Smart speaker / voice recorder
    NETWORK = 21,    // Ordinary WiFi AP (opt-in; not a surveillance match)
    COMPUTER = 22,   // WiFi client device: phone/laptop/etc (opt-in; OUI or randomized-MAC probe)
    COUNT = 23
};

inline const char *detectionTypeName(DetectionType t) {
    switch (t) {
        case DetectionType::FLOCK: return "FLOCK";
        case DetectionType::AXON: return "AXON";
        case DetectionType::META: return "META";
        case DetectionType::SKIMMER: return "SKIMMER";
        case DetectionType::RAVEN: return "RAVEN";
        case DetectionType::AIRTAG: return "AIRTAG";
        case DetectionType::DRONE: return "DRONE";
        case DetectionType::ALPR: return "ALPR";
        case DetectionType::CAMERA: return "CAMERA";
        case DetectionType::SAMSUNG_TAG: return "SAMSUNG_TAG";
        case DetectionType::GOOGLE_TAG: return "GOOGLE_TAG";
        case DetectionType::TILE: return "TILE";
        case DetectionType::RING: return "RING";
        case DetectionType::DEAUTH: return "DEAUTH";
        case DetectionType::EVILTWIN: return "EVIL TWIN";
        case DetectionType::IBEACON: return "IBEACON";
        case DetectionType::HACKER: return "HACKER";
        case DetectionType::LORAWAN: return "LORAWAN";
        case DetectionType::MINE: return "MY ALERT";
        case DetectionType::LISTENER: return "LISTENER";
        case DetectionType::NETWORK: return "NETWORK";
        case DetectionType::COMPUTER: return "COMPUTER";
        default: return "UNKNOWN";
    }
}

// How sure we are that a match is what it claims to be. Plain LOW/MEDIUM/HIGH
// collide with Arduino pin-state macros, hence the _CONF suffix (as upstream).
enum class Confidence : uint8_t { LOW_CONF, MED_CONF, HIGH_CONF };
