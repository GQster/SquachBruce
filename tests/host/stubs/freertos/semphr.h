// Host stub for freertos/semphr.h. Single-threaded tests: the recursive
// mutex is a no-op handle (non-null so StoreLock takes the lock path).
// Thread-safety of the store is therefore NOT tested here.
#pragma once
#include "freertos/FreeRTOS.h"
typedef void *SemaphoreHandle_t;
inline SemaphoreHandle_t xSemaphoreCreateRecursiveMutex() {
    static int dummy;
    return &dummy;
}
inline BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t, TickType_t) { return pdTRUE; }
inline BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t) { return pdTRUE; }
