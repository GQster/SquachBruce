#include "menu_snapshot.h"
#include "freertos/semphr.h"
#include "serial_json.h"

static MenuSnapshot snap;
static SemaphoreHandle_t snapMx = nullptr;
static bool streamOn = false;

// Most menus open without a title, but the phone needs one to say where it is. Those
// are named after the item that opened them. `path` is the chain of open menus, so
// returning to one restores its name. Labels are kept as a hash: small Strings come
// from internal RAM, which the radios need.
struct OpenMenu {
    String title;
    uint32_t labels = 0;
};
static std::vector<OpenMenu> path;
static constexpr size_t MAX_PATH = 8;

static uint32_t hashLabels(const std::vector<String> &labels) {
    uint32_t h = 2166136261u; // FNV-1a
    for (const String &l : labels) {
        for (size_t i = 0; i < l.length(); i++) h = (h ^ (uint8_t)l[i]) * 16777619u;
        h = (h ^ 0xFF) * 16777619u; // label boundary
    }
    return h;
}

static String resolveTitle(uint8_t type, const String &given, const std::vector<String> &labels) {
    const uint32_t h = hashLabels(labels);
    if (type == 0) path.clear(); // main menu: everything below it is closed
    for (size_t i = path.size(); i-- > 0;) {
        if (given.length() ? path[i].title != given : path[i].labels != h) continue;
        path.resize(i + 1);
        path[i].labels = h;
        return path[i].title;
    }
    // Same menu with changed entries, or back in a parent whose entries changed.
    if (!given.length() && !snap.runningLabel.length() && !path.empty()) {
        path.back().labels = h;
        return path.back().title;
    }
    OpenMenu m;
    m.title = given.length() ? given : snap.runningLabel;
    m.labels = h;
    if (path.size() >= MAX_PATH) path.erase(path.begin());
    path.push_back(m);
    return m.title;
}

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
    String t = resolveTitle(type, title ? title : "", labels);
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
        if (snap.active && !label.length() && !path.empty()) path.pop_back(); // left with Esc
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
