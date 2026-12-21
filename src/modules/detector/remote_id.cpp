// ASTM F3411 / OpenDroneID decoding. See remote_id.h.
#include "remote_id.h"

#include <string.h>

namespace {

constexpr size_t MSG_SIZE = 25;
constexpr uint8_t APP_CODE = 0x0D;

uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
int32_t rd32s(const uint8_t *p) {
    return (int32_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
                     ((uint32_t)p[3] << 24));
}
uint32_t rd32(const uint8_t *p) { return (uint32_t)rd32s(p); }

// Copy a null-padded text field, dropping non-printable bytes (IDs are
// supposed to be ASCII; a binary session id degrades to what is printable).
void copyText(char *out, size_t outSz, const uint8_t *p, size_t n) {
    size_t w = 0;
    for (size_t i = 0; i < n && p[i]; i++) {
        if (p[i] >= 0x20 && p[i] < 0x7F && w + 1 < outSz) out[w++] = (char)p[i];
    }
    while (w > 0 && out[w - 1] == ' ') w--; // trim padding spaces
    out[w] = 0;
}

bool latLonValid(int32_t latE7, int32_t lonE7) {
    return latE7 >= -900000000 && latE7 <= 900000000 && lonE7 >= -1800000000 &&
           lonE7 <= 1800000000;
}

float decodeAlt(uint16_t raw, bool &has) {
    has = raw != 0; // raw 0 encodes -1000 m = unknown
    return raw * 0.5f - 1000.0f;
}

bool decodeMessage(const uint8_t *m, RemoteIdInfo &out) {
    uint8_t type = m[0] >> 4;
    uint8_t version = m[0] & 0x0F;
    if (version > 2) return false; // F3411-19=0, ASD-STAN=1, F3411-22a=2
    switch (type) {
        case 0: { // Basic ID
            out.hasBasic = true;
            out.idType = m[1] >> 4;
            out.uaType = m[1] & 0x0F;
            copyText(out.uasId, sizeof(out.uasId), m + 2, 20);
            return true;
        }
        case 1: { // Location/Vector
            int32_t lat = rd32s(m + 5), lon = rd32s(m + 9);
            if (!latLonValid(lat, lon)) return false;
            uint8_t flags = m[1];
            out.hasLocation = true;
            out.status = flags >> 4;
            out.heightType = (flags >> 2) & 1;
            if (m[2] <= 180) { // 255 = unknown; EW flag adds 180
                out.hasHeading = true;
                out.headingDeg = (int16_t)(m[2] + ((flags & 0x02) ? 180 : 0));
                if (out.headingDeg >= 360) out.headingDeg -= 360;
            } else {
                out.hasHeading = false;
                out.headingDeg = -1;
            }
            if (m[3] != 255) {
                out.hasSpeed = true;
                out.speedMs = (flags & 0x01) ? (m[3] * 0.75f + 63.75f) : (m[3] * 0.25f);
            } else {
                out.hasSpeed = false;
            }
            out.vspeedMs = (int8_t)m[4] * 0.5f;
            out.latE7 = lat;
            out.lonE7 = lon;
            bool hasBaro = false;
            float baro = decodeAlt(rd16(m + 13), hasBaro);
            out.altitudeM = decodeAlt(rd16(m + 15), out.hasAltitude);
            if (!out.hasAltitude && hasBaro) {
                out.hasAltitude = true;
                out.altitudeM = baro;
            }
            out.heightM = decodeAlt(rd16(m + 17), out.hasHeight);
            uint16_t ts = rd16(m + 21);
            out.hasTimestamp = ts != 0xFFFF;
            out.timestampSec = ts * 0.1f;
            return true;
        }
        case 3: // Self ID: m[1] = description type, m[2..24] text
            out.hasSelfId = true;
            copyText(out.selfId, sizeof(out.selfId), m + 2, 23);
            return true;
        case 4: { // System
            int32_t lat = rd32s(m + 2), lon = rd32s(m + 6);
            if (!latLonValid(lat, lon)) return false;
            out.hasSystem = true;
            out.opLocType = m[1] & 0x03;
            out.hasOpPosition = (lat != 0 || lon != 0);
            out.opLatE7 = lat;
            out.opLonE7 = lon;
            out.opAltitudeM = decodeAlt(rd16(m + 18), out.hasOpAltitude);
            out.systemTimestamp = rd32(m + 20);
            return true;
        }
        case 5: // Operator ID: m[1] = ID type, m[2..21] id
            out.hasOperatorId = true;
            copyText(out.operatorId, sizeof(out.operatorId), m + 2, 20);
            return true;
        default:
            return false; // Authentication (2) and reserved types: skip
    }
}

} // namespace

bool parseRemoteIdMessages(const uint8_t *data, size_t len, RemoteIdInfo &out) {
    if (!data || len < MSG_SIZE) return false;
    bool any = false;
    if ((data[0] >> 4) == 0x0F) { // message pack
        if ((data[0] & 0x0F) > 2) return false;
        if (len < 3 || data[1] != MSG_SIZE) return false;
        uint8_t count = data[2];
        if (count == 0 || count > 9) return false;
        if (len < 3 + (size_t)count * MSG_SIZE) return false;
        for (uint8_t i = 0; i < count; i++)
            if (decodeMessage(data + 3 + (size_t)i * MSG_SIZE, out)) any = true;
    } else {
        any = decodeMessage(data, out);
    }
    if (any) out.valid = true;
    return any;
}

bool parseRemoteIdAppPayload(const uint8_t *data, size_t len, RemoteIdInfo &out) {
    if (!data || len < 2 + MSG_SIZE || data[0] != APP_CODE) return false;
    return parseRemoteIdMessages(data + 2, len - 2, out); // skip code+counter
}

bool extractBleRemoteId(const uint8_t *ad, size_t len, RemoteIdInfo &out) {
    if (!ad) return false;
    size_t i = 0;
    while (i + 1 < len) {
        uint8_t fieldLen = ad[i];
        if (fieldLen == 0 || i + 1 + fieldLen > len) break;
        // Service data (0x16), 16-bit UUID 0xFFFA little-endian.
        if (ad[i + 1] == 0x16 && fieldLen >= 3 && ad[i + 2] == 0xFA && ad[i + 3] == 0xFF) {
            if (parseRemoteIdAppPayload(ad + i + 4, fieldLen - 3, out)) {
                strcpy(out.source, "ble");
                return true;
            }
        }
        i += 1 + fieldLen;
    }
    return false;
}

bool extractWifiBeaconRemoteId(const uint8_t *frame, size_t len, RemoteIdInfo &out) {
    // Beacon: 24B header + 12B fixed params, then IEs from offset 36.
    if (!frame || len < 38) return false;
    size_t i = 36;
    while (i + 2 <= len) {
        uint8_t id = frame[i];
        uint8_t elen = frame[i + 1];
        if (i + 2 + elen > len) break;
        const uint8_t *v = frame + i + 2;
        if (id == 0xDD && elen >= 4) { // vendor-specific IE
            bool asdStan = v[0] == 0xFA && v[1] == 0x0B && v[2] == 0xBC;
            bool parrot = v[0] == 0x90 && v[1] == 0x3A && v[2] == 0xE6;
            if ((asdStan || parrot) && v[3] == APP_CODE) {
                // IE value: OUI(3) + type/app code(1) + counter(1) + pack.
                // Reuse the app-payload parser from the app code byte.
                if (parseRemoteIdAppPayload(v + 3, elen - 3, out)) {
                    strcpy(out.source, "wifi-beacon");
                    return true;
                }
            }
        }
        i += 2 + elen;
    }
    return false;
}

bool extractWifiNanRemoteId(const uint8_t *frame, size_t len, RemoteIdInfo &out) {
    // NAN public action frame: 24B header, category 0x04, action 0x09,
    // OUI 50:6F:9A, OUI type 0x13, then NAN attributes; the Service
    // Descriptor Attribute carries service hash 88:69:19:9D:92:09 and
    // service info = app code + counter + message pack. Attribute
    // framing varies by sender, so anchor on the hash and scan the
    // remainder for a strictly-valid app payload.
    static const uint8_t kHash[6] = {0x88, 0x69, 0x19, 0x9D, 0x92, 0x09};
    if (!frame || len < 24 + 6 + 6 + 2 + MSG_SIZE) return false;
    if (frame[24] != 0x04 || frame[25] != 0x09) return false;
    if (frame[26] != 0x50 || frame[27] != 0x6F || frame[28] != 0x9A || frame[29] != 0x13)
        return false;
    for (size_t i = 30; i + 6 <= len; i++) {
        if (memcmp(frame + i, kHash, 6) != 0) continue;
        for (size_t j = i + 6; j + 2 + MSG_SIZE <= len; j++) {
            if (frame[j] != APP_CODE) continue;
            RemoteIdInfo trial = out;
            if (parseRemoteIdAppPayload(frame + j, len - j, trial)) {
                out = trial;
                strcpy(out.source, "wifi-nan");
                return true;
            }
        }
        return false; // hash present but no valid payload: not ours to guess
    }
    return false;
}

bool mergeRemoteId(RemoteIdInfo &dst, const RemoteIdInfo &src) {
    if (!src.valid) return false;
    bool changed = !dst.valid;
    if (src.source[0] && strcmp(dst.source, src.source) != 0) {
        strncpy(dst.source, src.source, sizeof(dst.source) - 1);
        dst.source[sizeof(dst.source) - 1] = 0;
    }
    if (src.hasBasic) {
        if (!dst.hasBasic || strcmp(dst.uasId, src.uasId) != 0) changed = true;
        dst.hasBasic = true;
        strncpy(dst.uasId, src.uasId, sizeof(dst.uasId) - 1);
        dst.uasId[sizeof(dst.uasId) - 1] = 0;
        dst.idType = src.idType;
        dst.uaType = src.uaType;
    }
    if (src.hasLocation) {
        if (!dst.hasLocation || dst.latE7 != src.latE7 || dst.lonE7 != src.lonE7 ||
            dst.altitudeM != src.altitudeM || dst.speedMs != src.speedMs ||
            dst.headingDeg != src.headingDeg || dst.status != src.status)
            changed = true;
        dst.hasLocation = true;
        dst.status = src.status;
        dst.latE7 = src.latE7;
        dst.lonE7 = src.lonE7;
        dst.hasAltitude = src.hasAltitude;
        dst.altitudeM = src.altitudeM;
        dst.hasHeight = src.hasHeight;
        dst.heightM = src.heightM;
        dst.heightType = src.heightType;
        dst.hasHeading = src.hasHeading;
        dst.headingDeg = src.headingDeg;
        dst.hasSpeed = src.hasSpeed;
        dst.speedMs = src.speedMs;
        dst.vspeedMs = src.vspeedMs;
        dst.hasTimestamp = src.hasTimestamp;
        dst.timestampSec = src.timestampSec;
    }
    if (src.hasSelfId) {
        if (!dst.hasSelfId || strcmp(dst.selfId, src.selfId) != 0) changed = true;
        dst.hasSelfId = true;
        strncpy(dst.selfId, src.selfId, sizeof(dst.selfId) - 1);
        dst.selfId[sizeof(dst.selfId) - 1] = 0;
    }
    if (src.hasSystem) {
        if (!dst.hasSystem || dst.opLatE7 != src.opLatE7 || dst.opLonE7 != src.opLonE7)
            changed = true;
        dst.hasSystem = true;
        dst.opLocType = src.opLocType;
        dst.hasOpPosition = src.hasOpPosition;
        dst.opLatE7 = src.opLatE7;
        dst.opLonE7 = src.opLonE7;
        dst.hasOpAltitude = src.hasOpAltitude;
        dst.opAltitudeM = src.opAltitudeM;
        dst.systemTimestamp = src.systemTimestamp;
    }
    if (src.hasOperatorId) {
        if (!dst.hasOperatorId || strcmp(dst.operatorId, src.operatorId) != 0) changed = true;
        dst.hasOperatorId = true;
        strncpy(dst.operatorId, src.operatorId, sizeof(dst.operatorId) - 1);
        dst.operatorId[sizeof(dst.operatorId) - 1] = 0;
    }
    dst.valid = true;
    return changed;
}
