// Host tests for src/core/menu_snapshot.cpp: the title the phone shows for a menu.
// Most menus open without one and are named after the item that opened them.
#include "menu_snapshot.h"
#include "serial_json.h"

#include <SerialDevice.h>
#include <cstdio>
#include <string>

SerialDevice *serialDevice = nullptr;

static int checks = 0, fails = 0;
#define CHECK_TITLE(want)                                                        \
    do {                                                                         \
        checks++;                                                                \
        std::string got = menuSnapshotGet().title.c_str();                       \
        if (got != (want)) {                                                     \
            fails++;                                                             \
            std::printf("FAIL %s:%d: title \"%s\", expected \"%s\"\n", __FILE__,  \
                        __LINE__, got.c_str(), want);                            \
        }                                                                        \
    } while (0)

static void show(uint8_t type, const char *title, std::vector<String> labels, int index = 0) {
    std::vector<bool> on(labels.size(), true), sel(labels.size(), false);
    menuSnapshotPublish(type, title, index, labels, on, sel);
}
static void tap(const char *label) { menuSnapshotSetRunning(String(label)); }
static void esc() { menuSnapshotSetRunning(String("")); }

static const std::vector<String> MAIN = {"WiFi", "BLE"}, WIFI = {"Wifi Atks", "Sniffer"},
                                 ATKS = {"Target", "Beacon"}, YESNO = {"Yes", "No"};

int main() {
    show(0, "Main Menu", MAIN);
    CHECK_TITLE("Main Menu");
    tap("WiFi");
    show(1, "WiFi", WIFI);
    CHECK_TITLE("WiFi");
    tap("Wifi Atks");
    show(2, "", ATKS);
    CHECK_TITLE("Wifi Atks");

    // Moving the cursor redraws the same menu.
    show(2, "", ATKS, 1);
    CHECK_TITLE("Wifi Atks");

    // A tool ran and its menu came back: not renamed after the tool.
    tap("Beacon");
    show(2, "", ATKS);
    CHECK_TITLE("Wifi Atks");

    // The same prompt reached from two places is named after each.
    tap("Target");
    show(2, "", YESNO);
    CHECK_TITLE("Target");
    esc();
    show(2, "", ATKS);
    CHECK_TITLE("Wifi Atks");
    tap("Beacon");
    show(2, nullptr, YESNO);
    CHECK_TITLE("Beacon");

    // Back out with Esc to a parent whose entries changed meanwhile.
    esc();
    show(2, "", {"Target", "Beacon", "Stop"});
    CHECK_TITLE("Wifi Atks");
    esc();
    show(1, "WiFi", WIFI);
    CHECK_TITLE("WiFi");

    // The main menu closes everything: nothing leaks into the next branch.
    show(0, "Main Menu", MAIN);
    tap("BLE");
    show(1, "Bluetooth", {"BLE Spam"});
    tap("BLE Spam");
    show(2, "", ATKS); // same entries as before, different place
    CHECK_TITLE("BLE Spam");

    // Deep chains stay bounded and keep naming the newest menu.
    for (int i = 0; i < 30; i++) {
        String name = String("L") + String(i);
        tap(name.c_str());
        show(2, "", {name, String("x")});
    }
    CHECK_TITLE("L29");

    std::printf("%d checks, %d failures\n", checks, fails);
    return fails ? 1 : 0;
}
