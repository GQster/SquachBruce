#include "menu_snapshot.h"
#include "freertos/semphr.h"
#include "serial_json.h"

static MenuSnapshot snap;
static SemaphoreHandle_t snapMx = nullptr;
static bool streamOn = false;

static void lock() {
    if (!snapMx) snapMx = xSemaphoreCreateRecursiveMutex();
    if (snapMx) xSemaphoreTakeRecursive(snapMx, portMAX_DELAY);
}
static void unlock() {
    if (snapMx) xSemaphoreGiveRecursive(snapMx);
}

// Emit outside the snapshot lock (serial write can block on USB).
static void maybeStream(bool changed) {
    if (changed && streamOn) serialJsonPrintln(menuSnapshotJson(true));
}

void menuSnapshotPublish(
    uint8_t type, const char *title, int index, const std::vector<String> &labels,
    const std::vector<bool> &enabled, const std::vector<bool> &selected
) {
    bool changed = false;
    lock();
    String t = title ? title : "";
    if (!snap.active || snap.type != type || snap.title != t || snap.index != index ||
        snap.labels != labels || snap.enabled != enabled || snap.selected != selected ||
        snap.runningLabel.length()) {
        snap.type = type;
        snap.title = t;
        snap.index = index;
        snap.labels = labels;
        snap.enabled = enabled;
        snap.selected = selected;
        snap.active = true;
        snap.runningLabel = "";
        snap.seq++;
        changed = true;
    }
    unlock();
    maybeStream(changed);
}

void menuSnapshotSetRunning(const String &label) {
    bool changed = false;
    lock();
    if (snap.active || snap.runningLabel != label) {
        snap.active = false;
        snap.index = -1;
        snap.runningLabel = label;
        snap.seq++;
        changed = true;
    }
    unlock();
    maybeStream(changed);
}

MenuSnapshot menuSnapshotGet() {
    lock();
    MenuSnapshot copy = snap;
    unlock();
    return copy;
}

String menuSnapshotJson(bool ev) {
    MenuSnapshot s = menuSnapshotGet();
    String j = ev ? "{\"ev\":\"menu\"," : "{";
    j += "\"seq\":" + String(s.seq);
    j += ",\"type\":" + String((int)s.type);
    j += ",\"title\":" + jsonStr(s.title);
    j += ",\"index\":" + String(s.index);
    j += ",\"active\":" + String(s.active ? "true" : "false");
    j += ",\"running\":" + jsonStr(s.runningLabel);
    j += ",\"options\":[";
    for (size_t i = 0; i < s.labels.size(); i++) {
        if (i) j += ",";
        j += "{\"n\":" + String((unsigned)i) + ",\"label\":" + jsonStr(s.labels[i]) +
             ",\"enabled\":" + String(i < s.enabled.size() && s.enabled[i] ? "true" : "false") +
             ",\"selected\":" + String(i < s.selected.size() && s.selected[i] ? "true" : "false") + "}";
    }
    j += "]}";
    return j;
}

void menuStreamSet(bool on) { streamOn = on; }
bool menuStreamGet() { return streamOn; }
