// Host stub for esp32-hal-psram.h - tests toggle whether PSRAM is present.
#pragma once

inline bool g_psramFound = true;
inline bool psramFound() { return g_psramFound; }
