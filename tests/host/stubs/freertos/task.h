// Host stub for freertos/task.h. Tasks are never really scheduled; creation,
// deletion and suspension are counted (and can be made to fail) so lifecycle
// tests can assert exactly which API the firmware used.
#pragma once
#include "freertos/FreeRTOS.h"

typedef void *TaskHandle_t;
typedef void (*TaskFunction_t)(void *);

inline int g_taskCreateCalls = 0;
inline int g_taskCreateWithCapsCalls = 0;
inline int g_taskDeleteCalls = 0;
inline int g_taskDeleteWithCapsCalls = 0;
inline int g_taskSuspendCalls = 0;
inline BaseType_t g_taskCreateResult = pdPASS;
inline BaseType_t g_taskCreateWithCapsResult = pdPASS;

inline BaseType_t xTaskCreatePinnedToCore(TaskFunction_t, const char *, uint32_t, void *,
                                          int, TaskHandle_t *handle, int) {
    g_taskCreateCalls++;
    if (g_taskCreateResult != pdPASS) return g_taskCreateResult;
    if (handle) *handle = (TaskHandle_t)0x1;
    return pdPASS;
}

inline BaseType_t xTaskCreatePinnedToCoreWithCaps(TaskFunction_t, const char *, uint32_t, void *,
                                                  int, TaskHandle_t *handle, int, uint32_t) {
    g_taskCreateWithCapsCalls++;
    if (g_taskCreateWithCapsResult != pdPASS) return g_taskCreateWithCapsResult;
    if (handle) *handle = (TaskHandle_t)0x2;
    return pdPASS;
}

// Other tasks get to run while one waits; a test can put their work here.
inline void (*g_onTaskDelay)() = nullptr;
inline void vTaskDelay(TickType_t) {
    if (g_onTaskDelay) g_onTaskDelay();
}
inline void vTaskDelete(TaskHandle_t) { g_taskDeleteCalls++; }
inline void vTaskDeleteWithCaps(TaskHandle_t) { g_taskDeleteWithCapsCalls++; }
inline void vTaskSuspend(TaskHandle_t) { g_taskSuspendCalls++; }
