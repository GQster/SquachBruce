// Host stub for freertos/task.h. No task is ever created in tests;
// detectorTaskFn's loop body is exercised piecemeal via its callees.
#pragma once
#include "freertos/FreeRTOS.h"
typedef void *TaskHandle_t;
inline BaseType_t xTaskCreatePinnedToCore(void (*)(void *), const char *, uint32_t, void *,
                                          int, TaskHandle_t *, int) {
    return pdTRUE;
}
inline void vTaskDelay(TickType_t) {}
inline void vTaskDelete(TaskHandle_t) {}
