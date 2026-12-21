// ASTM F3411 / OpenDroneID (Remote ID) decoding for the detector.
//
// Pure byte parsing, no Arduino/radio dependencies, so host tests exercise
// it directly. Message layout follows the OpenDroneID reference
// implementation (opendroneid-core-c, Apache-2.0): 25-byte messages,
// type in the high nibble of byte 0, protocol version in the low nibble,
// little-endian fields, lat/lon in 1e-7 degrees, altitudes in 0.5 m
// steps offset by -1000 m (raw 0 = unknown).
//
// Transports decoded:
//   BLE  service data UUID 0xFFFA, app code 0x0D + counter + message/pack
//   WiFi beacon vendor IE (0xDD), OUI FA:0B:BC (ASD-STAN) or 90:3A:E6
//        (Parrot), type 0x0D + counter + message/pack
//   WiFi NAN public action frame, service hash 88:69:19:9D:92:09,
//        service info carrying app code 0x0D + counter + message/pack
//
// Remote ID is unauthenticated: everything here is what the transmitter
// claims, not verified fact.
#pragma once

#include <stddef.h>
#include <stdint.h>

struct RemoteIdInfo {
    bool valid = false;        // at least one message decoded
    char source[12] = {0};     // "ble" | "wifi-beacon" | "wifi-nan"

    // Basic ID (type 0)
    bool hasBasic = false;
    char uasId[21] = {0};      // serial / registration / session id
    uint8_t idType = 0;        // 0 none 1 serial 2 CAA reg 3 UTM 4 session
    uint8_t uaType = 0;        // 2 = helicopter/multirotor, etc.

    // Location/Vector (type 1)
    bool hasLocation = false;
    uint8_t status = 0;        // 0 undeclared 1 ground 2 airborne 3 emergency 4 RID failure
    int32_t latE7 = 0;
    int32_t lonE7 = 0;
    bool hasAltitude = false;
    float altitudeM = 0;       // geodetic altitude, metres
    bool hasHeight = false;
    float heightM = 0;         // height above takeoff/ground per heightType
    uint8_t heightType = 0;    // 0 above takeoff, 1 above ground
    bool hasHeading = false;
    int16_t headingDeg = -1;   // 0-359
    bool hasSpeed = false;
    float speedMs = 0;         // horizontal ground speed
    float vspeedMs = 0;        // vertical speed, +up
    bool hasTimestamp = false;
    float timestampSec = 0;    // seconds after the hour (Location message)

    // Self ID (type 3)
    bool hasSelfId = false;
    char selfId[24] = {0};

    // System (type 4): operator / takeoff position
    bool hasSystem = false;
    uint8_t opLocType = 0;     // 0 takeoff 1 live operator 2 fixed
    bool hasOpPosition = false;
    int32_t opLatE7 = 0;
    int32_t opLonE7 = 0;
    bool hasOpAltitude = false;
    float opAltitudeM = 0;
    uint32_t systemTimestamp = 0; // seconds since 2019-01-01 UTC, 0 = unknown

    // Operator ID (type 5)
    bool hasOperatorId = false;
    char operatorId[21] = {0};
};

// Decode one 25-byte message or a message pack (type 0xF) at data[0..len).
// Merges into `out` (later messages overwrite earlier fields of the same
// group). Returns true if at least one known message decoded.
bool parseRemoteIdMessages(const uint8_t *data, size_t len, RemoteIdInfo &out);

// Decode an app payload: 0x0D app code + counter byte + message/pack.
bool parseRemoteIdAppPayload(const uint8_t *data, size_t len, RemoteIdInfo &out);

// BLE advertising payload (AD structures): find 0xFFFA service data.
bool extractBleRemoteId(const uint8_t *ad, size_t len, RemoteIdInfo &out);

// 802.11 beacon frame (management header + fixed params + IEs).
bool extractWifiBeaconRemoteId(const uint8_t *frame, size_t len, RemoteIdInfo &out);

// 802.11 NAN public action frame.
bool extractWifiNanRemoteId(const uint8_t *frame, size_t len, RemoteIdInfo &out);

// Merge src's decoded groups into dst (src wins per group). Returns true
// if dst materially changed (new group, new ID, or moved position).
bool mergeRemoteId(RemoteIdInfo &dst, const RemoteIdInfo &src);
