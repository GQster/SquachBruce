// Host stub for freertos/queue.h — a REAL byte-copy FIFO (not a no-op),
// so tests can inspect exactly what wifiRxCb / the BLE callback queued,
// and feed processWifiObs/upsert from the same items the task would pop.
#pragma once
#include "freertos/FreeRTOS.h"
#include <cstddef>
#include <cstring>
#include <deque>
#include <vector>

struct FakeQueue {
    size_t itemSize;
    size_t capacity;
    std::deque<std::vector<uint8_t>> items;
};
typedef FakeQueue *QueueHandle_t;

inline QueueHandle_t xQueueCreate(size_t length, size_t itemSize) {
    return new FakeQueue{itemSize, length, {}};
}
inline BaseType_t xQueueSend(QueueHandle_t q, const void *item, TickType_t) {
    if (!q || q->items.size() >= q->capacity) return pdFALSE;
    const uint8_t *p = (const uint8_t *)item;
    q->items.emplace_back(p, p + q->itemSize);
    return pdTRUE;
}
inline BaseType_t xQueueSendFromISR(QueueHandle_t q, const void *item, BaseType_t *) {
    return xQueueSend(q, item, 0);
}
inline BaseType_t xQueueReceive(QueueHandle_t q, void *out, TickType_t) {
    if (!q || q->items.empty()) return pdFALSE;
    std::memcpy(out, q->items.front().data(), q->itemSize);
    q->items.pop_front();
    return pdTRUE;
}
