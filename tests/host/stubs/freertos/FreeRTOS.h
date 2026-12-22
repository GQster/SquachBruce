// Host stub for freertos/FreeRTOS.h.
#pragma once
#include <cstdint>
typedef long BaseType_t;
typedef uint32_t TickType_t;
constexpr BaseType_t pdTRUE = 1;
constexpr BaseType_t pdFALSE = 0;
constexpr BaseType_t pdPASS = 1;    // == pdTRUE on real FreeRTOS
constexpr BaseType_t pdFAIL = 0;    // == pdFALSE on real FreeRTOS
constexpr TickType_t portMAX_DELAY = 0xFFFFFFFFu;
#define pdMS_TO_TICKS(ms) ((TickType_t)(ms))
