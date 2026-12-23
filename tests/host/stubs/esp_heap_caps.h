// Host stub for esp_heap_caps.h - capability bits plus the largest-free-block
// query used by the radio memory gates. Tests set g_largestDmaBlock.
#pragma once
#include <cstddef>
#include <cstdint>

constexpr uint32_t MALLOC_CAP_8BIT = 1u << 2;
constexpr uint32_t MALLOC_CAP_DMA = 1u << 3;
constexpr uint32_t MALLOC_CAP_SPIRAM = 1u << 10;

inline size_t g_largestDmaBlock = 64 * 1024;
inline size_t heap_caps_get_largest_free_block(uint32_t) { return g_largestDmaBlock; }

// Total free DMA-capable memory, used by radioBleLowMemMsg() to tell
// fragmentation (lots free, no big block) from real pressure. Tests set g_freeDma.
inline size_t g_freeDma = 128 * 1024;
inline size_t heap_caps_get_free_size(uint32_t) { return g_freeDma; }
