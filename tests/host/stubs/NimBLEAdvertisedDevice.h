// Host stub for NimBLEAdvertisedDevice.h. Mirrors the accessors
// detector.cpp's BLE callback uses; setters exist only for tests.
// Address storage is LSB-first in val[], exactly as NimBLE keeps it,
// so the callback's byte-flip is genuinely exercised.
#pragma once
#include <cstdint>
#include <cstring>
#include <vector>

class NimBLEAddress {
public:
    struct Base { uint8_t val[6] = {0}; };
    const Base *getBase() const { return &_base; }
    void setRawLsbFirst(const uint8_t raw[6]) { std::memcpy(_base.val, raw, 6); }

private:
    Base _base;
};

class NimBLEAdvertisedDevice {
public:
    const NimBLEAddress &getAddress() const { return _addr; }
    int getRSSI() const { return _rssi; }
    const std::vector<uint8_t> &getPayload() const { return _payload; }

    // Test-only construction helpers.
    void setAddressPrintedOrder(const uint8_t mac[6]) {
        uint8_t raw[6];
        for (int i = 0; i < 6; i++) raw[i] = mac[5 - i]; // NimBLE: LSB first
        _addr.setRawLsbFirst(raw);
    }
    void setRSSI(int r) { _rssi = r; }
    void setPayload(std::vector<uint8_t> p) { _payload = std::move(p); }

private:
    NimBLEAddress _addr;
    int _rssi = -127;
    std::vector<uint8_t> _payload;
};
