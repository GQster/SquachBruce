// Host stub for SerialDevice.h - serial_json.cpp only calls println().
#pragma once
#include <Arduino.h>

class SerialDevice {
public:
    virtual ~SerialDevice() = default;
    void println(const String &) {}
    void println(const char *) {}
};
