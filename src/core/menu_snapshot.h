// Thread-safe snapshot of the menu currently shown by loopOptions().
//
// loopOptions() runs on loopTask with (often local) option vectors, while
// the serial task answers `menu get` / streams changes to the phone page.
// The old getOptionsJSON() read the GLOBAL `options` vector, which is
// stale/wrong for the ~29 call sites passing local vectors (Config etc.).
// loopOptions() now publishes a copy here on entry/redraw and marks it
// inactive + runningLabel on dispatch, so the phone mirror always shows
// what is actually on the (possibly absent) screen.
#pragma once

#include <Arduino.h>
#include <vector>

struct MenuSnapshot {
    uint32_t seq = 0;        // bumps on every visible change
    uint8_t type = 2;        // MENU_TYPE_MAIN=0 SUBMENU=1 REGULAR=2
    String title;
    int index = -1;          // highlighted item, -1 when inactive
    std::vector<String> labels;
    std::vector<bool> enabled;
    std::vector<bool> selected;
    bool active = false;     // a menu is waiting for input
    String runningLabel;     // tool dispatched from a menu, "" if none
};

// Called by loopOptions() on entry and on every redraw.
void menuSnapshotPublish(
    uint8_t type, const char *title, int index, const std::vector<String> &labels,
    const std::vector<bool> &enabled, const std::vector<bool> &selected
);
// Called by loopOptions() when an item is dispatched (tool starts) and
// when a menu is exited with Esc (label "" = nothing running).
void menuSnapshotSetRunning(const String &label);

MenuSnapshot menuSnapshotGet();
// {"seq":..,"type":..,"title":..,"index":..,"active":..,"running":..,
//  "options":[{"n":0,"label":..,"enabled":true,"selected":false},...]}
// With ev=true the object is prefixed {"ev":"menu",...} for streaming.
String menuSnapshotJson(bool ev = false);

// Unsolicited {"ev":"menu",...} lines on seq change (default off; the
// phone page enables it on connect). Emission happens from whichever
// task published the change, under the serial JSON mutex.
void menuStreamSet(bool on);
bool menuStreamGet();
