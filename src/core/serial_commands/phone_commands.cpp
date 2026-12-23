// Phone-page (USB) JSON API: the phone is the only screen, so everything
// the board can do must be reachable over the cable. Commands (one JSON
// object per reply line; free-form args base64-encoded, see
// docs/DETECTOR.md for the full protocol):
//
//   sys info | sys reboot | sys power <sleep|deepsleep|off>
//   sys bleapi <on|off|toggle> | sys serial <usb|uart>
//   sys factory_reset | sys appstore
//   menu get|up|down|select [n [seq]]|back|home|goto <n> [seq]|stream on|off
//   files list|stat|mkdir|delete <fs> <b64path>
//   files rename <fs> <b64old> <b64new>
//   files read <fs> <b64path> <offset> <len<=384>
//   files write <fs> <b64path> <b64data<=384B>
//   files write_begin <fs> <b64path> <total> / write_chunk <b64<=384B> /
//         write_end / write_abort
//   cfg get [full] | cfg set <key> <b64value>
//   cfg wifi_list [full] | wifi_add <b64ssid> <b64pwd> | wifi_remove <b64ssid>
//   cfg ap <b64ssid> <b64pwd> | webui <b64user> <b64pwd>
//   cfg colors <pri565> <sec565> <bg565>
//   tool status|start <sdr|channel|sniffer|evilportal|ble|signal [wifi|ble]>|stop|
//        set <key> <value>          (panels: core/tool_stream.h)
//   screen get|stream on|off      (registered in screen_commands.cpp,
//                                  sharing the legacy `screen` composite)
//
// Threading: callbacks run on the serial task. Menu/tool actions are
// NEVER called directly from here -- presses are injected as single
// consumptions (see injectPress) so tools run on loopTask exactly as
// if a physical button was pressed once. File writes are refused
// while a menu tool is running (FS races with the tool).
//
// Back vs Home: `menu back` is exactly ONE Esc consumption -- up one
// menu level, or out of a running tool to its parent menu. `menu
// home` unwinds to the main menu (returnToMenu + repeated single Esc
// presses until the main-menu snapshot shows). Holding/re-asserting
// Esc for a fixed window (the old injectPress) cascaded: loopOptions
// consumed it, popped one level, the parent menu re-entered and
// consumed the still-asserted flag again, all the way home -- that
// was the "Back takes me home" bug.
#include "phone_commands.h"
#include "core/main_menu.h"
#include "core/menu_snapshot.h"
#include "core/mykeyboard.h"
#include "core/powerSave.h"
#include "core/settings.h"
#include "core/radio_mem.h"
#include "core/sd_functions.h"
#include "core/serial_json.h"
#include "core/tool_stream.h"
#include "hal/power/gauge.h"
#include "modules/detector/detector.h"
#include "modules/wifi/crack_capture.h"
#include <SD.h>
#include <WiFi.h>
#include <globals.h>

#if defined(CONFIG_IDF_TARGET_ESP32S3) && !defined(LITE_VERSION)
// WiFite platform DMA diagnostics (lib/BruceWifite); surfaced in `sys info`.
extern "C" void wf_platform_diag_json(char *out, size_t cap);
#endif

static void reply(const String &j) { serialJsonPrintln(j); }
static bool fail(const String &cmd, const String &err) {
    reply("{\"ok\":false,\"cmd\":" + jsonStr(cmd) + ",\"error\":" + jsonStr(err) + "}");
    return false;
}
static bool okCmd(const String &cmd, const String &extra = "") {
    reply("{\"ok\":true,\"cmd\":" + jsonStr(cmd) + extra + "}");
    return true;
}

// Inject exactly one press: assert the flag and stop as soon as the
// consumer's check() clears it, so one `menu back` pops exactly one
// menu level (or exits one tool) instead of cascading to the main
// menu while the flag is held. Same semantics as tool_stream's
// singlePress. The input task clears stale flags after ~75 ms, so
// re-assert a few times if nobody consumed it yet (menu/tool loop
// busy drawing); if still unconsumed (e.g. Esc at the main menu,
// which ignores it) give up and clear the flag.
static void injectPress(volatile bool &flag) {
    for (int attempt = 0; attempt < 4; attempt++) {
        AnyKeyPress = true;
        SerialCmdPress = true;
        flag = true;
        unsigned long t0 = millis();
        while (millis() - t0 < 60) {
            if (!flag) return; // consumed exactly once
            vTaskDelay(pdMS_TO_TICKS(2));
        }
    }
    flag = false;
    AnyKeyPress = false;
    SerialCmdPress = false;
}

// Home: unwind all the way to the main menu. returnToMenu breaks the
// menu/tool loops that check it; repeated single Esc presses pop the
// ones that only listen for Esc. Stop as soon as the snapshot shows
// the main menu active; bounded so a tool that ignores both cannot
// wedge the serial task. Evil Portal's Esc opens an Exit/View/Resume
// menu instead of exiting -- drive it to "Exit Portal" (same as
// tool_stream's evilExitSequence).
static void injectHome() {
    unsigned long deadline = millis() + 3000;
    for (int i = 0; i < 16 && millis() < deadline; i++) {
        MenuSnapshot snap = menuSnapshotGet();
        if (snap.active && snap.type == 0) return; // main menu shown
        if (snap.active && !snap.labels.empty() && snap.labels[0] == "Exit Portal") {
            forceMenuOption = 0;
        } else {
            returnToMenu = true; // unwind loops that check it
            injectPress(EscPress);
        }
        // Let loopTask finish the transition before deciding again.
        unsigned long t0 = millis();
        while (millis() - t0 < 120 && millis() < deadline) {
            MenuSnapshot now = menuSnapshotGet();
            if (now.active && now.type == 0) return;
            if (now.seq != snap.seq) break;
            vTaskDelay(pdMS_TO_TICKS(10));
        }
    }
}

// ---------------------------------------------------------------- sys
// Why the board last restarted. From the phone a crash, a power dip and an unplugged
// cable all look like "disconnected".
static const char *resetReasonStr() {
    switch (esp_reset_reason()) {
        case ESP_RST_POWERON: return "power on";
        case ESP_RST_EXT: return "reset button";
        case ESP_RST_SW: return "software restart";
        case ESP_RST_PANIC: return "crash";
        case ESP_RST_INT_WDT:
        case ESP_RST_TASK_WDT:
        case ESP_RST_WDT: return "watchdog (hang)";
        case ESP_RST_BROWNOUT: return "brownout (not enough power)";
        case ESP_RST_DEEPSLEEP: return "deep sleep";
        case ESP_RST_USB: return "usb reset";
        default: return "unknown";
    }
}

static String fsUsageJson(bool mounted, uint64_t total, uint64_t used) {
    return "{\"mounted\":" + String(mounted ? "true" : "false") +
           ",\"total\":" + String((unsigned long long)total) +
           ",\"used\":" + String((unsigned long long)used) + "}";
}

static bool sysInfo() {
    int batt = hal_gauge_get_percent(); // -1 = no gauge on this board
    wifi_mode_t mode = WiFi.getMode();
    const char *modeStr = mode == WIFI_MODE_STA    ? "sta"
                          : mode == WIFI_MODE_AP   ? "ap"
                          : mode == WIFI_MODE_APSTA ? "apsta"
                                                    : "off";
    String ip = "";
    if (mode & WIFI_MODE_STA) ip = WiFi.localIP().toString();
    if ((ip == "" || ip == "0.0.0.0") && (mode & WIFI_MODE_AP)) ip = WiFi.softAPIP().toString();
    if (ip == "0.0.0.0") ip = "";
    MenuSnapshot snap = menuSnapshotGet();
    bool sd = sdcardMounted;
    String j = "{\"ok\":true,\"cmd\":\"sys.info\"";
    j += ",\"version\":" + jsonStr(BRUCE_VERSION);
    j += ",\"commit\":" + jsonStr(GIT_COMMIT_HASH);
    j += ",\"device\":" + jsonStr(DEVICE_NAME);
    j += ",\"chip\":" + jsonStr(ESP.getChipModel());
    j += ",\"chipRev\":" + String((int)ESP.getChipRevision());
    j += ",\"cores\":" + String((int)ESP.getChipCores());
    j += ",\"cpuMHz\":" + String((int)ESP.getCpuFreqMHz());
    j += ",\"flash\":" + String((unsigned)ESP.getFlashChipSize());
    j += ",\"heapTotal\":" + String((unsigned)ESP.getHeapSize());
    j += ",\"heapFree\":" + String((unsigned)ESP.getFreeHeap());
    j += ",\"psramTotal\":" + String((unsigned)ESP.getPsramSize());
    j += ",\"psramFree\":" + String((unsigned)ESP.getFreePsram());
    j += ",\"dmaLargest\":" + String((unsigned)radioLargestDmaBlock());
    j += ",\"dmaFree\":" + String((unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA));
#if defined(CONFIG_IDF_TARGET_ESP32S3) && !defined(LITE_VERSION)
    {
        char wfd[400];
        wf_platform_diag_json(wfd, sizeof(wfd));
        j += ",\"wfDiag\":";
        j += wfd;
    }
#endif
    j += ",\"uptimeMs\":" + String((unsigned)millis());
    j += ",\"resetReason\":" + jsonStr(resetReasonStr());
    j += ",\"battery\":" + String(batt < 0 ? "null" : String(batt));
    j += ",\"littlefs\":" + fsUsageJson(true, LittleFS.totalBytes(), LittleFS.usedBytes());
    j += ",\"sd\":" + fsUsageJson(sd, sd ? SD.totalBytes() : 0, sd ? SD.usedBytes() : 0);
    j += ",\"wifi\":{\"mode\":" + jsonStr(modeStr) + ",\"ssid\":" + jsonStr(WiFi.SSID()) +
         ",\"ip\":" + jsonStr(ip) + ",\"rssi\":" + String((int)WiFi.RSSI()) +
         ",\"mac\":" + jsonStr(WiFi.macAddress()) + "}";
    j += ",\"detector\":" + DetectorEngine::instance().statusJson();
    j += ",\"webui\":" + String(isWebUIActive ? "true" : "false");
    j += ",\"ble\":" + String(BLEConnected ? "true" : "false");
#if !defined(LITE_VERSION)
    j += ",\"bleApi\":" + String(bleApiEnabled() ? "true" : "false");
#else
    j += ",\"bleApi\":false";
#endif
    j += ",\"sleeping\":" + String(isSleeping ? "true" : "false");
    j += ",\"menuActive\":" + String(snap.active ? "true" : "false");
    j += ",\"running\":" + jsonStr(snap.runningLabel);
    j += "}";
    reply(j);
    return true;
}

static uint32_t sysCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String a1 = cmd.getArgument("a1").getValue();
    sub.trim();
    sub.toLowerCase();
    a1.trim();
    a1.toLowerCase();
    if (sub == "info" || sub == "") {
        if (isSleeping) sleepModeOff(); // any USB contact wakes sleep
        return sysInfo();
    }
    if (sub == "power") {
        if (a1 == "sleep") {
            okCmd("sys.power", ",\"action\":\"sleep\"");
            serialDevice->flush();
            sleepModeOn(); // wake: next sys info over USB, or a key press
            return true;
        }
        if (a1 == "deepsleep" || a1 == "off") {
            okCmd("sys.power", ",\"action\":" + jsonStr(a1));
            serialDevice->flush();
            vTaskDelay(pdMS_TO_TICKS(100));
            if (a1 == "deepsleep") goToDeepSleep();
            else powerOff();
            return true;
        }
        return fail("sys.power", "sys power sleep|deepsleep|off");
    }
    if (sub == "bleapi") {
#if defined(LITE_VERSION)
        return fail("sys.bleapi", "BLE API not in this build");
#else
        bool want;
        if (a1 == "on") want = true;
        else if (a1 == "off") want = false;
        else if (a1 == "toggle" || a1 == "") want = !bleApiEnabled();
        else return fail("sys.bleapi", "sys bleapi on|off|toggle");
        if (want != bleApiEnabled()) enableBLEAPI();
        if (want != bleApiEnabled()) return fail("sys.bleapi", radioBleLowMemMsg());
        return okCmd("sys.bleapi", ",\"bleApi\":" + String(bleApiEnabled() ? "true" : "false"));
#endif
    }
    if (sub == "serial") {
        if (!bruceConfig.devMode) return fail("sys.serial", "dev mode off");
        if (a1 == "usb") {
            okCmd("sys.serial", ",\"serial\":\"usb\"");
            USBserial.setSerialOutput(&Serial);
            Serial1.end();
            return true;
        }
        if (a1 == "uart") {
            // Reply first: after this the USB page hears nothing.
            okCmd("sys.serial", ",\"serial\":\"uart\"");
            serialDevice->flush();
            if (bruceConfigPins.SDCARD_bus.checkConflict(bruceConfigPins.uart_bus.rx) ||
                bruceConfigPins.SDCARD_bus.checkConflict(bruceConfigPins.uart_bus.tx))
                sdcardSPI.end();
            if (bruceConfigPins.CC1101_bus.checkConflict(bruceConfigPins.uart_bus.rx) ||
                bruceConfigPins.CC1101_bus.checkConflict(bruceConfigPins.uart_bus.tx) ||
                bruceConfigPins.NRF24_bus.checkConflict(bruceConfigPins.uart_bus.rx) ||
                bruceConfigPins.NRF24_bus.checkConflict(bruceConfigPins.uart_bus.tx))
                AUX_SPI.end();
            pinMode(bruceConfigPins.uart_bus.rx, INPUT);
            pinMode(bruceConfigPins.uart_bus.tx, OUTPUT);
            Serial1.begin(115200, SERIAL_8N1, bruceConfigPins.uart_bus.rx,
                          bruceConfigPins.uart_bus.tx);
            USBserial.setSerialOutput(&Serial1);
            return true;
        }
        return fail("sys.serial", "sys serial usb|uart");
    }
    if (sub == "factory_reset") {
        okCmd("sys.factory_reset");
        serialDevice->flush();
        vTaskDelay(pdMS_TO_TICKS(100));
        bruceConfigPins.factoryReset();
        bruceConfig.factoryReset(); // restarts
        return true;
    }
    if (sub == "appstore") {
#if defined(LITE_VERSION)
        return fail("sys.appstore", "app store not in this build");
#else
        if (appStoreInstalled()) return okCmd("sys.appstore", ",\"installed\":true");
        installAppStoreJS();
        return okCmd("sys.appstore", ",\"installed\":" +
                     String(appStoreInstalled() ? "true" : "false"));
#endif
    }
    if (sub == "reboot") {
        okCmd("sys.reboot");
        serialDevice->flush();
        vTaskDelay(pdMS_TO_TICKS(100));
        ESP.restart();
        return true;
    }
    return fail("sys", "sys info|reboot|power <sleep|deepsleep|off>|bleapi <on|off|toggle>|serial <usb|uart>|factory_reset|appstore");
}

// ---------------------------------------------------------------- menu
static uint32_t menuCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String a1 = cmd.getArgument("a1").getValue();
    String a2 = cmd.getArgument("a2").getValue();
    sub.trim();
    sub.toLowerCase();
    a1.trim();
    a2.trim();
    MenuSnapshot snap = menuSnapshotGet();

    if (sub == "get" || sub == "") {
        reply(menuSnapshotJson());
        return true;
    }
    if (sub == "stream") {
        a1.toLowerCase();
        if (a1 != "on" && a1 != "off") return fail("menu.stream", "menu stream on|off");
        menuStreamSet(a1 == "on");
        return okCmd("menu.stream", ",\"stream\":" + String(menuStreamGet() ? "true" : "false"));
    }
    if (sub == "up" || sub == "down") {
        injectPress(sub == "up" ? PrevPress : NextPress);
        return okCmd("menu." + sub);
    }
    if (sub == "back") {
        injectPress(EscPress);
        return okCmd("menu.back");
    }
    if (sub == "home") {
        if (snap.active && snap.type == 0) return okCmd("menu.home"); // already home
        injectHome();
        return okCmd("menu.home");
    }
    if (sub == "goto" || sub == "select") {
        if (a1 == "") {
            if (sub == "goto") return fail("menu.goto", "menu goto <n> [seq]");
            // Bare select: menu -> force current item (bypasses the 600 ms
            // SEL grace); tool running -> inject Sel for its own UI.
            if (snap.active && snap.index >= 0) {
                toolPanelOnMenuSelect(snap.labels[snap.index]);
                forceMenuOption = snap.index;
                return okCmd("menu.select", ",\"n\":" + String(snap.index));
            }
            injectPress(SelPress);
            return okCmd("menu.select");
        }
        int n = a1.toInt();
        if (!snap.active) return fail("menu." + sub, "no active menu (tool running: " + snap.runningLabel + ")");
        if (a2 != "" && (uint32_t)a2.toInt() != snap.seq)
            return fail("menu." + sub, "stale seq, menu changed");
        if (n < 0 || n >= (int)snap.labels.size() || !snap.enabled[n])
            return fail("menu." + sub, "index out of range or disabled");
        if (sub == "goto") {
            forceMenuIndex = n; // consumed by loopOptions, moves highlight
            return okCmd("menu.goto", ",\"n\":" + String(n));
        }
        toolPanelOnMenuSelect(snap.labels[n]);
        forceMenuOption = n; // dispatch on loopTask, with arbitration
        return okCmd("menu.select", ",\"n\":" + String(n) + ",\"label\":" + jsonStr(snap.labels[n]));
    }
    return fail("menu", "menu get|up|down|select [n [seq]]|back|home|goto <n> [seq]|stream on|off");
}

// ---------------------------------------------------------------- files
static const size_t FILE_CHUNK = 384;       // bytes; base64 = 512 chars/line
static const uint32_t FILE_MAX_WRITE = 4 * 1024 * 1024;
static const int FILE_MAX_ENTRIES = 200;

struct WriteSession {
    bool open = false;
    FS *fs = nullptr;
    String fsName;
    String path;
    File file;
    uint32_t total = 0;
    uint32_t written = 0;
};
static WriteSession writeSession;

static FS *pickFs(const String &name, String &err) {
    if (name == "littlefs") return &LittleFS;
    if (name == "sd") {
        if (!sdcardMounted && !setupSdCard()) {
            err = "sd not mounted";
            return nullptr;
        }
        return &SD;
    }
    err = "fs must be littlefs|sd";
    return nullptr;
}

static bool toolRunning(String &label) {
    MenuSnapshot s = menuSnapshotGet();
    label = s.runningLabel;
    return !s.active && label.length() > 0;
}

// Decode + normalize a base64 path arg. Root "/" only allowed when allowRoot.
static bool decodePath(const String &b64, String &path, String &err, bool allowRoot = false) {
    String raw;
    if (!b64DecodeStr(b64, raw, 240)) {
        err = "bad base64 path";
        return false;
    }
    if (!normalizeFsPath(raw, path)) {
        err = "path escapes root or invalid";
        return false;
    }
    if (path == "/" && !allowRoot) {
        err = "refusing operation on /";
        return false;
    }
    return true;
}

static bool filesList(FS *fs, const String &fsName, const String &path) {
    File dir = fs->open(path);
    if (!dir || !dir.isDirectory()) return fail("files.list", "not a directory: " + path);
    String j = "{\"ok\":true,\"cmd\":\"files.list\",\"fs\":" + jsonStr(fsName) +
               ",\"path\":" + jsonStr(path) + ",\"entries\":[";
    int count = 0;
    bool truncated = false;
    File entry = dir.openNextFile();
    while (entry) {
        if (count >= FILE_MAX_ENTRIES) {
            truncated = true;
            entry.close();
            break;
        }
        String name = entry.name();
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        if (count) j += ",";
        j += "{\"name\":" + jsonStr(name) +
             ",\"dir\":" + String(entry.isDirectory() ? "true" : "false") +
             ",\"size\":" + String((unsigned)entry.size()) + "}";
        count++;
        entry.close();
        entry = dir.openNextFile();
    }
    dir.close();
    j += "],\"truncated\":" + String(truncated ? "true" : "false") + "}";
    reply(j);
    return true;
}

static uint32_t filesCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String a1 = cmd.getArgument("a1").getValue();
    String a2 = cmd.getArgument("a2").getValue();
    String a3 = cmd.getArgument("a3").getValue();
    String a4 = cmd.getArgument("a4").getValue();
    sub.trim();
    sub.toLowerCase();
    a1.trim();
    a2.trim();
    a3.trim();
    a4.trim();
    String err, path;

    // Chunked write session: write_chunk/write_end/write_abort take no fs.
    if (sub == "write_chunk") {
        if (!writeSession.open) return fail("files.write_chunk", "no write session");
        std::vector<uint8_t> data;
        if (!b64Decode(a1, data, FILE_CHUNK)) return fail("files.write_chunk", "bad base64 or chunk >384B");
        if (writeSession.written + data.size() > writeSession.total)
            return fail("files.write_chunk", "chunk exceeds declared total");
        if (data.size() && writeSession.file.write(data.data(), data.size()) != data.size())
            return fail("files.write_chunk", "write failed (fs full?)");
        writeSession.written += data.size();
        return okCmd("files.write_chunk", ",\"written\":" + String(writeSession.written));
    }
    if (sub == "write_end" || sub == "write_abort") {
        if (!writeSession.open) return fail("files." + sub, "no write session");
        writeSession.file.close();
        bool complete = writeSession.written == writeSession.total;
        String p = writeSession.path;
        uint32_t written = writeSession.written;
        FS *fs = writeSession.fs;
        writeSession = WriteSession();
        if (sub == "write_abort") {
            fs->remove(p);
            return okCmd("files.write_abort", ",\"path\":" + jsonStr(p));
        }
        if (!complete) return fail("files.write_end", "incomplete: " + String(written) + " bytes, file kept");
        return okCmd("files.write_end", ",\"path\":" + jsonStr(p) + ",\"size\":" + String(written));
    }

    String fsName = a1;
    fsName.toLowerCase();
    FS *fs = pickFs(fsName, err);
    if (!fs) return fail("files." + sub, err);

    bool mutating = sub == "mkdir" || sub == "delete" || sub == "rename" || sub == "write" ||
                    sub == "write_begin";
    String running;
    if (mutating && toolRunning(running))
        return fail("files." + sub, "tool running (" + running + "), writes refused");

    if (sub == "list" || sub == "stat") {
        if (!decodePath(a2, path, err, true)) return fail("files." + sub, err);
        if (sub == "list") return filesList(fs, fsName, path);
        File f = fs->open(path);
        if (!f) return fail("files.stat", "not found: " + path);
        bool isDir = f.isDirectory();
        unsigned size = f.size();
        f.close();
        return okCmd("files.stat", ",\"fs\":" + jsonStr(fsName) + ",\"path\":" + jsonStr(path) +
                                       ",\"dir\":" + String(isDir ? "true" : "false") +
                                       ",\"size\":" + String(size));
    }
    if (sub == "mkdir") {
        if (!decodePath(a2, path, err)) return fail("files.mkdir", err);
        if (fs->exists(path)) return fail("files.mkdir", "already exists: " + path);
        if (!fs->mkdir(path)) return fail("files.mkdir", "mkdir failed: " + path);
        return okCmd("files.mkdir", ",\"path\":" + jsonStr(path));
    }
    if (sub == "delete") {
        if (!decodePath(a2, path, err)) return fail("files.delete", err);
        if (!fs->exists(path)) return fail("files.delete", "not found: " + path);
        if (!deleteFromSd(*fs, path)) return fail("files.delete", "delete failed: " + path);
        return okCmd("files.delete", ",\"path\":" + jsonStr(path));
    }
    if (sub == "rename") {
        String newPath;
        if (!decodePath(a2, path, err)) return fail("files.rename", err);
        if (!decodePath(a3, newPath, err)) return fail("files.rename", err);
        if (!fs->exists(path)) return fail("files.rename", "not found: " + path);
        if (fs->exists(newPath)) return fail("files.rename", "target exists: " + newPath);
        if (!fs->rename(path, newPath)) return fail("files.rename", "rename failed");
        return okCmd("files.rename", ",\"path\":" + jsonStr(newPath));
    }
    if (sub == "read") {
        if (!decodePath(a2, path, err)) return fail("files.read", err);
        long offset = a3.toInt();
        long len = a4 == "" ? (long)FILE_CHUNK : a4.toInt();
        if (offset < 0 || len <= 0 || len > (long)FILE_CHUNK)
            return fail("files.read", "offset>=0, 1<=len<=384");
        File f = fs->open(path, FILE_READ);
        if (!f || f.isDirectory()) return fail("files.read", "not a file: " + path);
        unsigned size = f.size();
        if (!f.seek(offset)) {
            f.close();
            return fail("files.read", "seek failed");
        }
        uint8_t buf[FILE_CHUNK];
        size_t got = f.read(buf, len);
        f.close();
        bool eof = offset + (long)got >= (long)size;
        return okCmd("files.read", ",\"path\":" + jsonStr(path) + ",\"offset\":" + String(offset) +
                                       ",\"size\":" + String(size) +
                                       ",\"eof\":" + String(eof ? "true" : "false") +
                                       ",\"data\":\"" + b64Encode(buf, got) + "\"");
    }
    if (sub == "write") {
        if (!decodePath(a2, path, err)) return fail("files.write", err);
        std::vector<uint8_t> data;
        if (!b64Decode(a3, data, FILE_CHUNK)) return fail("files.write", "bad base64 or data >384B");
        File f = fs->open(path, FILE_WRITE);
        if (!f) return fail("files.write", "cannot open: " + path);
        size_t wrote = data.size() ? f.write(data.data(), data.size()) : 0;
        f.close();
        if (wrote != data.size()) return fail("files.write", "write failed (fs full?)");
        return okCmd("files.write", ",\"path\":" + jsonStr(path) + ",\"size\":" + String((unsigned)wrote));
    }
    if (sub == "write_begin") {
        if (writeSession.open) return fail("files.write_begin", "write session already open");
        if (!decodePath(a2, path, err)) return fail("files.write_begin", err);
        long total = a3.toInt();
        if (total < 0 || total > (long)FILE_MAX_WRITE)
            return fail("files.write_begin", "total 0..4194304");
        File f = fs->open(path, FILE_WRITE);
        if (!f) return fail("files.write_begin", "cannot open: " + path);
        writeSession.open = true;
        writeSession.fs = fs;
        writeSession.fsName = fsName;
        writeSession.path = path;
        writeSession.file = f;
        writeSession.total = total;
        writeSession.written = 0;
        return okCmd("files.write_begin", ",\"path\":" + jsonStr(path) + ",\"total\":" + String(total));
    }
    return fail("files", "files list|stat|mkdir|delete|rename|read|write|write_begin|write_chunk|write_end|write_abort");
}

// ---------------------------------------------------------------- cfg
static String redact(const String &pwd, bool full) {
    if (full) return pwd;
    return pwd.length() ? "***" : "";
}

static bool parseIntRange(const String &v, long lo, long hi, long &out);
static String spiPinsJson(const BruceConfigPins::SPIPins &b) {
    return "{\"sck\":" + String((int)b.sck) + ",\"miso\":" + String((int)b.miso) +
           ",\"mosi\":" + String((int)b.mosi) + ",\"cs\":" + String((int)b.cs) +
           ",\"io0\":" + String((int)b.io0) + ",\"io2\":" + String((int)b.io2) + "}";
}
static String pinsJson() {
    String j = "{\"cc1101\":" + spiPinsJson(bruceConfigPins.CC1101_bus);
    j += ",\"nrf24\":" + spiPinsJson(bruceConfigPins.NRF24_bus);
    j += ",\"pn532\":" + spiPinsJson(bruceConfigPins.PN532_bus);
    j += ",\"sdcard\":" + spiPinsJson(bruceConfigPins.SDCARD_bus);
    j += ",\"spi\":" + spiPinsJson(bruceConfigPins.outer_bus);
    j += ",\"i2c\":{\"sda\":" + String((int)bruceConfigPins.i2c_bus.sda) +
         ",\"scl\":" + String((int)bruceConfigPins.i2c_bus.scl) + "}";
    j += ",\"uart\":{\"rx\":" + String((int)bruceConfigPins.uart_bus.rx) +
         ",\"tx\":" + String((int)bruceConfigPins.uart_bus.tx) + "}";
    j += ",\"gps\":{\"rx\":" + String((int)bruceConfigPins.gps_bus.rx) +
         ",\"tx\":" + String((int)bruceConfigPins.gps_bus.tx) + "}";
    j += ",\"badusb\":{\"rx\":" + String((int)bruceConfigPins.badusb_bus.rx) +
         ",\"tx\":" + String((int)bruceConfigPins.badusb_bus.tx) + "}";
    j += ",\"irTx\":" + String(bruceConfigPins.irTx);
    j += ",\"irRx\":" + String(bruceConfigPins.irRx);
    j += ",\"rfTx\":" + String(bruceConfigPins.rfTx);
    j += ",\"rfRx\":" + String(bruceConfigPins.rfRx);
    j += ",\"buzzer\":" + String(bruceConfigPins.buzzer);
    j += ",\"iButton\":" + String(bruceConfigPins.iButton);
    j += "}";
    return j;
}
static bool setPinField(BruceConfigPins::SPIPins &b, const String &field, gpio_num_t pin) {
    if (field == "sck") b.sck = pin;
    else if (field == "miso") b.miso = pin;
    else if (field == "mosi") b.mosi = pin;
    else if (field == "cs") b.cs = pin;
    else if (field == "io0") b.io0 = pin;
    else if (field == "io2") b.io2 = pin;
    else return false;
    return true;
}
// cfg set pin_<bus>_<field> <gpio -1..48>: device pins from Config > Advanced.
static bool cfgSetPin(const String &key, const String &v) {
    long n;
    if (!parseIntRange(v, -1, 48, n)) return false;
    gpio_num_t pin = (gpio_num_t)n;
    String rest = key.substring(4); // after pin_
    int us = rest.lastIndexOf('_');
    if (us < 0) {
        if (rest == "irtx") bruceConfigPins.setIrTxPin(n);
        else if (rest == "irrx") bruceConfigPins.setIrRxPin(n);
        else if (rest == "rftx") bruceConfigPins.setRfTxPin(n);
        else if (rest == "rfrx") bruceConfigPins.setRfRxPin(n);
        else if (rest == "buzzer") bruceConfigPins.setBuzzerPin(n);
        else if (rest == "ibutton") bruceConfigPins.setiButtonPin(n);
        else return false;
        return true;
    }
    String bus = rest.substring(0, us), field = rest.substring(us + 1);
    if (bus == "cc1101") { auto b = bruceConfigPins.CC1101_bus; if (!setPinField(b, field, pin)) return false; bruceConfigPins.setCC1101Pins(b); }
    else if (bus == "nrf24") { auto b = bruceConfigPins.NRF24_bus; if (!setPinField(b, field, pin)) return false; bruceConfigPins.setNrf24Pins(b); }
    else if (bus == "pn532") { auto b = bruceConfigPins.PN532_bus; if (!setPinField(b, field, pin)) return false; bruceConfigPins.setPn532Pins(b); }
    else if (bus == "sdcard") { auto b = bruceConfigPins.SDCARD_bus; if (!setPinField(b, field, pin)) return false; bruceConfigPins.setSDCardPins(b); }
    else if (bus == "spi") { auto b = bruceConfigPins.outer_bus; if (!setPinField(b, field, pin)) return false; bruceConfigPins.setSpiPins(b); }
    else if (bus == "i2c") {
        auto b = bruceConfigPins.i2c_bus;
        if (field == "sda") b.sda = pin; else if (field == "scl") b.scl = pin; else return false;
        bruceConfigPins.setI2CPins(b);
    } else if (bus == "uart" || bus == "gps" || bus == "badusb") {
        auto b = bus == "uart" ? bruceConfigPins.uart_bus
                 : bus == "gps" ? bruceConfigPins.gps_bus : bruceConfigPins.badusb_bus;
        if (field == "rx") b.rx = pin; else if (field == "tx") b.tx = pin; else return false;
        if (bus == "uart") bruceConfigPins.setUARTPins(b);
        else if (bus == "gps") { bruceConfigPins.gps_bus = b; bruceConfigPins.saveFile(); }
        else { bruceConfigPins.badusb_bus = b; bruceConfigPins.saveFile(); }
    } else return false;
    return true;
}

static String cfgJson(bool full) {
    String j = "{\"ok\":true,\"cmd\":\"cfg.get\",\"full\":" + String(full ? "true" : "false");
    j += ",\"bright\":" + String(bruceConfig.bright);
    j += ",\"dimmerSet\":" + String(bruceConfig.dimmerSet);
    j += ",\"tmz\":" + String(bruceConfig.tmz, 2);
    j += ",\"dst\":" + String(bruceConfig.dst ? "true" : "false");
    j += ",\"clock24hr\":" + String(bruceConfig.clock24hr ? "true" : "false");
    j += ",\"soundEnabled\":" + String(bruceConfig.soundEnabled);
    j += ",\"soundVolume\":" + String(bruceConfig.soundVolume);
    j += ",\"wifiAtStartup\":" + String(bruceConfig.wifiAtStartup);
    j += ",\"startupApp\":" + jsonStr(bruceConfig.startupApp);
    j += ",\"devMode\":" + String(bruceConfig.devMode);
    j += ",\"mainMenuStyle\":" + String(bruceConfig.mainMenuStyle);
    j += ",\"priColor\":" + String(bruceConfig.priColor);
    j += ",\"secColor\":" + String(bruceConfig.secColor);
    j += ",\"bgColor\":" + String(bruceConfig.bgColor);
    j += ",\"themePath\":" + jsonStr(bruceConfig.themePath);
    j += ",\"wifiAp\":{\"ssid\":" + jsonStr(bruceConfig.wifiAp.ssid) +
         ",\"pwd\":" + jsonStr(redact(bruceConfig.wifiAp.pwd, full)) + "}";
    j += ",\"webUI\":{\"user\":" + jsonStr(bruceConfig.webUI.user) +
         ",\"pwd\":" + jsonStr(redact(bruceConfig.webUI.pwd, full)) + "}";
    j += ",\"wifi\":[";
    bool first = true;
    for (auto &kv : bruceConfig.wifi) {
        if (!first) j += ",";
        first = false;
        j += "{\"ssid\":" + jsonStr(kv.first) + ",\"pwd\":" + jsonStr(redact(kv.second, full)) + "}";
    }
    j += "],\"instantBoot\":" + String(bruceConfig.instantBoot);
    j += ",\"keyboardLang\":" + jsonStr(bruceConfig.keyboardLang);
    j += ",\"automaticTimeUpdateViaNTP\":" +
         String(bruceConfig.automaticTimeUpdateViaNTP ? "true" : "false");
    j += ",\"badUSBBLEKeyboardLayout\":" + String(bruceConfig.badUSBBLEKeyboardLayout);
    j += ",\"badUSBBLEKeyDelay\":" + String(bruceConfig.badUSBBLEKeyDelay);
    j += ",\"badUSBBLEShowOutput\":" + String(bruceConfig.badUSBBLEShowOutput ? "true" : "false");
    j += ",\"bleName\":" + jsonStr(bruceConfigPins.bleName);
    j += ",\"rotation\":" + String(bruceConfigPins.rotation);
#ifdef HAS_RGB_LED
    j += ",\"hasLed\":true,\"led\":{\"bright\":" + String(bruceConfig.ledBright) +
         ",\"color\":" + String((unsigned)bruceConfig.ledColor) +
         ",\"blink\":" + String(bruceConfig.ledBlinkEnabled) +
         ",\"effect\":" + String(bruceConfig.ledEffect) +
         ",\"effectSpeed\":" + String(bruceConfig.ledEffectSpeed) +
         ",\"effectDirection\":" + String(bruceConfig.ledEffectDirection) + "}";
#else
    j += ",\"hasLed\":false,\"led\":null";
#endif
    j += ",\"wifiMac\":" + jsonStr(bruceConfig.wifiMAC);
    j += ",\"evilWifiNames\":[";
    { bool first = true;
      for (auto &n : bruceConfig.evilWifiNames) {
          if (!first) j += ",";
          first = false; j += jsonStr(n);
      } }
    j += "]";
    j += ",\"rfModule\":" + String(bruceConfigPins.rfModule);
    j += ",\"rfFreq\":" + String(bruceConfigPins.rfFreq, 2);
    j += ",\"rfFxdFreq\":" + String(bruceConfigPins.rfFxdFreq ? "true" : "false");
    j += ",\"startupApps\":[";
    {
        bool firstApp = true;
        for (auto &name : startupApp.getAppNames()) {
            if (!firstApp) j += ",";
            firstApp = false;
            j += jsonStr(name);
        }
    }
    j += "],\"menuItems\":[";
    {
        bool firstItem = true;
        for (auto *item : mainMenu.getItems()) {
            if (!firstItem) j += ",";
            firstItem = false;
            j += jsonStr(item->getName());
        }
    }
    j += "],\"pins\":" + pinsJson();
    j += ",\"disabledMenus\":[";
    for (size_t i = 0; i < bruceConfig.disabledMenus.size(); i++) {
        if (i) j += ",";
        j += jsonStr(bruceConfig.disabledMenus[i]);
    }
    j += "]}";
    return j;
}

static bool parseBool(const String &v, bool &out) {
    String s = v;
    s.toLowerCase();
    if (s == "true" || s == "1" || s == "on") out = true;
    else if (s == "false" || s == "0" || s == "off") out = false;
    else return false;
    return true;
}
static bool parseIntRange(const String &v, long lo, long hi, long &out) {
    if (!v.length()) return false;
    char *end = nullptr;
    out = strtol(v.c_str(), &end, 0);
    return end && *end == 0 && out >= lo && out <= hi;
}

static bool cfgSet(const String &key, const String &b64value) {
    String v;
    if (!b64DecodeStr(b64value, v, 256)) return fail("cfg.set", "bad base64 value");
    long n;
    bool b;
    if (key == "bright" && parseIntRange(v, 0, 100, n)) bruceConfig.setBright(n);
    else if (key == "dimmerSet" && parseIntRange(v, 0, 60, n)) bruceConfig.setDimmer(n);
    else if (key == "soundVolume" && parseIntRange(v, 0, 100, n)) bruceConfig.setSoundVolume(n);
    else if (key == "soundEnabled" && parseBool(v, b)) bruceConfig.setSoundEnabled(b ? 1 : 0);
    else if (key == "wifiAtStartup" && parseBool(v, b)) bruceConfig.setWifiAtStartup(b ? 1 : 0);
    else if (key == "devMode" && parseBool(v, b)) bruceConfig.setDevMode(b ? 1 : 0);
    else if (key == "dst" && parseBool(v, b)) bruceConfig.setDST(b);
    else if (key == "clock24hr" && parseBool(v, b)) bruceConfig.setClock24Hr(b);
    else if (key == "tmz") {
        float f = v.toFloat();
        if (f < -12 || f > 14 || (f == 0 && v != "0" && v != "0.0"))
            return fail("cfg.set", "tmz -12..14");
        bruceConfig.setTmz(f);
    } else if (key == "mainMenuStyle" && parseIntRange(v, 0, 1, n)) bruceConfig.setMainMenuStyle(n);
    else if (key == "startupApp") {
        if (v.length()) {
            bool known = false;
            for (auto &name : startupApp.getAppNames()) if (name == v) known = true;
            if (!known) return fail("cfg.set", "unknown startupApp (empty = main menu)");
        }
        bruceConfig.setStartupApp(v);
    } else if (key == "themePath") {
        String p;
        if (v.length() && !normalizeFsPath(v, p)) return fail("cfg.set", "bad themePath");
        bruceConfig.themePath = v.length() ? p : "";
        bruceConfig.saveFile();
    } else if (key == "priColor" || key == "secColor" || key == "bgColor") {
        if (!parseIntRange(v, 0, 65535, n)) return fail("cfg.set", key + " 0..65535 (RGB565)");
        uint16_t pri = bruceConfig.priColor, sec = bruceConfig.secColor, bg = bruceConfig.bgColor;
        if (key == "priColor") pri = n;
        else if (key == "secColor") sec = n;
        else bg = n;
        bruceConfig.setUiColor(pri, &sec, &bg);
    } else if (key == "disabledMenus") {
        bruceConfig.disabledMenus.clear();
        int start = 0;
        while (start <= (int)v.length() && v.length()) {
            int comma = v.indexOf(',', start);
            String item = comma < 0 ? v.substring(start) : v.substring(start, comma);
            item.trim();
            if (item.length()) bruceConfig.disabledMenus.push_back(item);
            if (comma < 0) break;
            start = comma + 1;
        }
        bruceConfig.saveFile();
    } else if (key == "instantBoot" && parseBool(v, b)) {
        bruceConfig.instantBoot = b ? 1 : 0;
        bruceConfig.saveFile();
    } else if (key == "automaticTimeUpdateViaNTP" && parseBool(v, b)) {
        bruceConfig.setAutomaticTimeUpdateViaNTP(b);
    } else if (key == "keyboardLang") {
        if (v != "QWERTY" && v != "AZERTY" && v != "QWERTZ")
            return fail("cfg.set", "keyboardLang QWERTY|AZERTY|QWERTZ");
        bruceConfig.keyboardLang = v;
        bruceConfig.saveFile();
    } else if (key == "badUSBBLEKeyboardLayout" && parseIntRange(v, 0, 20, n)) {
        bruceConfig.setBadUSBBLEKeyboardLayout(n);
    } else if (key == "badUSBBLEKeyDelay" && parseIntRange(v, 0, 1000, n)) {
        bruceConfig.setBadUSBBLEKeyDelay(n);
    } else if (key == "badUSBBLEShowOutput" && parseBool(v, b)) {
        bruceConfig.setBadUSBBLEShowOutput(b);
    } else if (key == "bleName") {
        if (!v.length() || v.length() > 30) return fail("cfg.set", "bleName 1..30 chars");
        bruceConfigPins.setBleName(v);
    } else if (key == "wifiMac") {
        if (v.length() && v.length() != 17) return fail("cfg.set", "wifiMac bad MAC");
        bruceConfig.setWifiMAC(v);
    } else if (key == "evilWifiNames") {
        bruceConfig.evilWifiNames.clear();
        int start = 0;
        while (start <= (int)v.length()) {
            int comma = v.indexOf(',', start);
            String nm = comma < 0 ? v.substring(start) : v.substring(start, comma);
            nm.trim();
            if (nm.length() && nm.length() <= 32) bruceConfig.evilWifiNames.insert(nm);
            if (comma < 0) break;
            start = comma + 1;
        }
        bruceConfig.saveFile();
    } else if (key == "rfModule" && parseIntRange(v, 0, 1, n)) {
        bruceConfigPins.setRfModule((RFModules)n);
    } else if (key == "rfFreq") {
        float f = v.toFloat();
        if (f < 300 || f > 928) return fail("cfg.set", "rfFreq range");
        bruceConfigPins.setRfFreq(f);
    } else if (key == "rfFxdFreq" && parseBool(v, b)) {
        bruceConfigPins.setRfFxdFreq(b ? 1 : 0);
    } else if (key == "rotation" && parseIntRange(v, 0, 3, n)) {
        bruceConfigPins.setRotation(n);
#ifdef HAS_RGB_LED
    } else if (key == "ledBright" && parseIntRange(v, 0, 100, n)) bruceConfig.setLedBright(n);
    else if (key == "ledColor" && parseIntRange(v, 0, 16777215, n)) bruceConfig.setLedColor(n);
    else if (key == "ledBlinkEnabled" && parseBool(v, b)) bruceConfig.setLedBlinkEnabled(b ? 1 : 0);
    else if (key == "ledEffect" && parseIntRange(v, 0, 9, n)) bruceConfig.setLedEffect(n);
    else if (key == "ledEffectSpeed" && parseIntRange(v, 0, 11, n)) bruceConfig.setLedEffectSpeed(n);
    else if (key == "ledEffectDirection" && parseIntRange(v, -1, 1, n) && n != 0)
        bruceConfig.setLedEffectDirection(n);
#endif
    } else if (key.startsWith("pin_")) {
        if (!cfgSetPin(key, v)) return fail("cfg.set", "bad pin key/value: " + key);
    } else {
        return fail("cfg.set", "unknown key or bad value: " + key);
    }
    return okCmd("cfg.set", ",\"key\":" + jsonStr(key));
}

bool phoneCfgDispatch(const String &subIn, const String &a1, const String &a2, const String &a3) {
    String sub = subIn;
    sub.toLowerCase();
    if (sub == "get" || sub == "") {
        String mode = a1;
        mode.toLowerCase();
        if (mode != "" && mode != "full") return fail("cfg.get", "cfg get [full]");
        reply(cfgJson(mode == "full"));
        return true;
    }
    if (sub == "set") return cfgSet(a1, a2);
    if (sub == "wifi_list") {
        String mode = a1;
        mode.toLowerCase();
        bool full = mode == "full";
        String j = "{\"ok\":true,\"cmd\":\"cfg.wifi_list\",\"wifi\":[";
        bool first = true;
        for (auto &kv : bruceConfig.wifi) {
            if (!first) j += ",";
            first = false;
            j += "{\"ssid\":" + jsonStr(kv.first) + ",\"pwd\":" + jsonStr(redact(kv.second, full)) + "}";
        }
        reply(j + "]}");
        return true;
    }
    if (sub == "wifi_add" || sub == "wifi_remove" || sub == "ap" || sub == "webui") {
        String x, y;
        if (!b64DecodeStr(a1, x, 128)) return fail("cfg." + sub, "bad base64 arg1");
        if (sub != "wifi_remove" && !b64DecodeStr(a2, y, 128))
            return fail("cfg." + sub, "bad base64 arg2");
        if (sub == "wifi_add") {
            if (!x.length() || x.length() > 32) return fail("cfg.wifi_add", "SSID 1..32 chars");
            if (y.length() > 63) return fail("cfg.wifi_add", "password <=63 chars");
            bruceConfig.addWifiCredential(x, y);
        } else if (sub == "wifi_remove") {
            if (!bruceConfig.hasWifiCredential(x)) return fail("cfg.wifi_remove", "unknown SSID");
            bruceConfig.removeWifiCredential(x);
        } else if (sub == "ap") {
            if (!x.length() || x.length() > 32) return fail("cfg.ap", "SSID 1..32 chars");
            if (y.length() < 8 || y.length() > 63) return fail("cfg.ap", "AP password 8..63 chars");
            bruceConfig.setWifiApCreds(x, y);
        } else {
            if (!x.length() || x.length() > 32) return fail("cfg.webui", "user 1..32 chars");
            if (y.length() < 1 || y.length() > 63) return fail("cfg.webui", "password 1..63 chars");
            bruceConfig.setWebUICreds(x, y);
        }
        return okCmd("cfg." + sub);
    }
    if (sub == "colors") {
        long pri, sec, bg;
        if (!parseIntRange(a1, 0, 65535, pri) || !parseIntRange(a2, 0, 65535, sec) ||
            !parseIntRange(a3, 0, 65535, bg))
            return fail("cfg.colors", "cfg colors <pri565> <sec565> <bg565>");
        uint16_t s = sec, b = bg;
        bruceConfig.setUiColor((uint16_t)pri, &s, &b);
        return okCmd("cfg.colors");
    }
    return fail("cfg", "cfg get [full]|set <key> <b64>|wifi_list [full]|wifi_add|wifi_remove|ap|webui|colors");
}

static uint32_t cfgCallback(cmd *c) {
    Command cmd(c);
    return phoneCfgDispatch(
        cmd.getArgument("sub").getValue(), cmd.getArgument("a1").getValue(),
        cmd.getArgument("a2").getValue(), cmd.getArgument("a3").getValue()
    );
}

// ---------------------------------------------------------------- tool
static uint32_t toolCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String a1 = cmd.getArgument("a1").getValue();
    String a2 = cmd.getArgument("a2").getValue();
    sub.trim();
    sub.toLowerCase();
    a1.trim();
    a2.trim();
    if (sub == "status" || sub == "") {
        reply(toolStatusJson());
        return true;
    }
    if (sub == "start") {
        String err, hint;
        bool running = false;
        if (!toolPanelStart(a1, err, hint, running, a2)) return fail("tool.start", err);
        String extra = ",\"tool\":" + jsonStr(toolPanelName()) +
                       ",\"running\":" + String(running ? "true" : "false");
        if (hint.length()) extra += ",\"hint\":" + jsonStr(hint);
        return okCmd("tool.start", extra);
    }
    if (sub == "stop") {
        String stopped = toolPanelName();
        toolPanelStop();
        return okCmd(
            "tool.stop",
            ",\"tool\":\"none\",\"running\":false,\"stopped\":" + jsonStr(stopped)
        );
    }
    if (sub == "set") {
        String err;
        if (!toolPanelSet(a1, a2, err)) return fail("tool.set", err);
        return okCmd(
            "tool.set",
            ",\"tool\":" + jsonStr(toolPanelName()) + ",\"key\":" + jsonStr(a1) +
                ",\"value\":" + jsonStr(a2)
        );
    }
    return fail("tool", "tool status|start <sdr|channel|sniffer|evilportal|ble|signal [wifi|ble]>|stop|set <key> <value>");
}

// ---------------------------------------------------------------- crack
// WiFi handshake/PMKID capture for the page Crack tab. The capture engine
// lives in modules/wifi/crack_capture.cpp; this only speaks JSON.
static uint32_t crackCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String a1 = cmd.getArgument("a1").getValue();
    String a2 = cmd.getArgument("a2").getValue();
    String a3 = cmd.getArgument("a3").getValue();
    String a4 = cmd.getArgument("a4").getValue();
    sub.trim();
    sub.toLowerCase();
    a1.trim();
    a2.trim();
    a3.trim();
#if defined(LITE_VERSION)
    (void)a1;
    (void)a2;
    (void)a3;
    (void)a4;
    return fail("crack", "not in this build");
#else
    // Any USB contact wakes sleep, whatever the subcommand (stop/status/
    // export included - they all reach the board over the cable).
    if (isSleeping) sleepModeOff();
    if (sub == "scan" || sub == "") {
        reply(crackScanJson());
        return true;
    }
    if (sub == "start") {
        long channel;
        if (!parseIntRange(a2, 1, 196, channel))
            return fail(
                "crack.start", "crack start <bssid> <channel> <deauth on|off> [b64ssid]"
            );
        String want = a3;
        want.toLowerCase();
        if (want != "on" && want != "off" && want != "")
            return fail("crack.start", "deauth on|off");
        bool deauth = want == "on";
        String ssid;
        if (a4.length() && !b64DecodeStr(a4, ssid, 32))
            return fail("crack.start", "bad base64 ssid");
        String err;
        if (!crackStart(a1, ssid, (int)channel, deauth, err)) return fail("crack.start", err);
        return okCmd(
            "crack.start", ",\"bssid\":" + jsonStr(a1) + ",\"ssid\":" + jsonStr(ssid) +
                               ",\"channel\":" + String((int)channel) +
                               ",\"deauth\":" + String(deauth ? "true" : "false")
        );
    }
    if (sub == "stop") {
        crackStop();
        return okCmd("crack.stop", ",\"running\":false");
    }
    if (sub == "status") {
        reply(crackStatusJson());
        return true;
    }
    if (sub == "deauth") {
        String v = a1;
        v.toLowerCase();
        if (v != "on" && v != "off") return fail("crack.deauth", "crack deauth on|off");
        crackDeauthSet(v == "on");
        return okCmd("crack.deauth", String(",\"deauth\":") + (v == "on" ? "true" : "false"));
    }
    if (sub == "export") {
        reply(crackExportJson());
        return true;
    }
    return fail(
        "crack", "crack scan|start <bssid> <channel> <deauth on|off> [b64ssid]|"
                 "stop|status|deauth on|off|export"
    );
#endif
}

void createPhoneCommands(SimpleCLI *cli) {
    Command sys = cli->addCommand("sys", sysCallback);
    sys.addPosArg("sub", "info");
    sys.addPosArg("a1", "");

    Command menu = cli->addCommand("menu", menuCallback);
    menu.addPosArg("sub", "get");
    menu.addPosArg("a1", "");
    menu.addPosArg("a2", "");

    Command files = cli->addCommand("files", filesCallback);
    files.addPosArg("sub", "list");
    files.addPosArg("a1", "");
    files.addPosArg("a2", "");
    files.addPosArg("a3", "");
    files.addPosArg("a4", "");

    Command tool = cli->addCommand("tool", toolCallback);
    tool.addPosArg("sub", "status");
    tool.addPosArg("a1", "");
    tool.addPosArg("a2", "");

    Command crack = cli->addCommand("crack", crackCallback);
    crack.addPosArg("sub", "status");
    crack.addPosArg("a1", "");
    crack.addPosArg("a2", "");
    crack.addPosArg("a3", "");
    crack.addPosArg("a4", "");

    Command cfg = cli->addCommand("cfg", cfgCallback);
    cfg.addPosArg("sub", "get");
    cfg.addPosArg("a1", "");
    cfg.addPosArg("a2", "");
    cfg.addPosArg("a3", "");
}
