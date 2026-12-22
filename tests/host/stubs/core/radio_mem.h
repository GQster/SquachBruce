// Host stub for core/radio_mem.h — memory gates always pass on the host.
#pragma once
#include <cstddef>

static inline size_t radioLargestDmaBlock() { return 64 * 1024; }
static inline bool radioHasMemForWifi() { return true; }
static inline bool radioHasMemForBle() { return true; }
