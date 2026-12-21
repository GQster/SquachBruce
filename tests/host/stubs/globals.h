// Host stub for Bruce globals.h — only symbols detector.cpp touches
// (menu drawing). Values are inert; the menu itself is not exercised.
#pragma once
#include "Arduino.h"
#include <cstdint>

inline bool returnToMenu = false;
inline int tftHeight = 240;
struct BruceConfigStub { uint16_t priColor = 0xFFFF; };
inline BruceConfigStub bruceConfig;
struct TftStub {
    void setTextColor(uint16_t) {}
    void drawString(const String &, int, int, int) {}
};
inline TftStub tft;
