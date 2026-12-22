// Host stub for esp_heap_caps.h - only the capability bits detector.cpp
// passes to xTaskCreatePinnedToCoreWithCaps.
#pragma once
#include <cstdint>

constexpr uint32_t MALLOC_CAP_8BIT = 1u << 2;
constexpr uint32_t MALLOC_CAP_SPIRAM = 1u << 10;
