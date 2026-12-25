// Serial `detector` commands: the primary phone/desktop interface.
//
// Transport is native USB CDC (or UART bridge, whichever Serial is on).
// All output is JSON lines so the WebUSB page (webui-usb/index.html) and
// plain terminal users share one protocol:
//
//   detector start            start full channel-hop + BLE, events on
//   detector stop
//   detector status           {"running":true,"mode":"full",...}
//   detector list             {"detections":[ ... ]}
//   detector clear
//   detector filter high|med|low
//   detector hunt AA:BB:CC:DD:EE:FF   lock on, stream hunt RSSI events
//   detector hunt off
//   detector stream on|off    unsolicited event lines (default on)
//
// Unsolicited events while running + streaming:
//   {"ev":"detect", ...detection fields...}
//   {"ev":"lost", ...}
//   {"ev":"hunt","mac":"...","rssi":-63}
#include "detector_commands.h"
#include "core/menu_snapshot.h"
#include "core/serial_json.h"
#include "core/tool_stream.h"
#include "modules/detector/detector.h"
#include "modules/wifi/crack_capture.h"
#include <globals.h>

static bool streamEvents = true;
static bool callbackInstalled = false;

static void installCallback() {
    if (callbackInstalled) return;
    callbackInstalled = true;
    DetectorEngine::instance().onEvent([](DetectorEvent ev, const Detection &d) {
        if (!streamEvents || !serialDevice) return;
        if (ev == DetectorEvent::HUNT_RSSI) {
            serialJsonPrintln(
                "{\"ev\":\"hunt\",\"mac\":\"" + DetectorEngine::macString(d.mac) +
                "\",\"rssi\":" + String((int)d.rssi) + "}"
            );
            return;
        }
        String j = DetectorEngine::detectionJson(d);
        // Splice the event tag in as the first field.
        String tag = ev == DetectorEvent::DETECTED ? "{\"ev\":\"detect\"," : "{\"ev\":\"lost\",";
        serialJsonPrintln(tag + j.substring(1));
    });
}

// Refuse to seize the radio while a menu tool is running (the reverse
// direction -- menu dispatch stopping the detector -- is in loopOptions).
static bool toolBlocksDetector() {
    // One radio owner: a tool panel (armed or active) blocks the detector.
    if (toolPanelArmed()) {
        serialJsonPrintln(
            "{\"ok\":false,\"error\":\"tool panel active: " + toolPanelName() +
            " (tool stop first)\"}"
        );
        return true;
    }
    MenuSnapshot s = menuSnapshotGet();
    if (!s.active && s.runningLabel.length() && s.runningLabel != "Detector") {
        serialJsonPrintln(
            "{\"ok\":false,\"error\":\"tool running: " + jsonEscapeStr(s.runningLabel) +
            " (back/home first)\"}"
        );
        return true;
    }
    return false;
}

static void printStatus() {
    serialJsonPrintln(DetectorEngine::instance().statusJson());
}

static uint32_t detectorCallback(cmd *c) {
    Command cmd(c);
    String sub = cmd.getArgument("sub").getValue();
    String arg = cmd.getArgument("arg").getValue();
    String arg2 = cmd.getArgument("arg2").getValue();
    sub.trim();
    sub.toLowerCase();
    arg.trim();
    arg2.trim();
    DetectorEngine &e = DetectorEngine::instance();
    installCallback();

    if (sub == "start") {
        if (toolBlocksDetector()) return false;
#if !defined(LITE_VERSION)
        crackStop(); // one radio owner: capture ends before scanning starts
#endif
        arg.toLowerCase();
        if (arg == "wifi" || arg == "ble")
            e.pickRadio(arg == "wifi" ? RadioPick::WIFI : RadioPick::BLE);
        bool ok = e.start();
        serialJsonPrintln(
            String("{\"ok\":") + (ok ? "true" : "false") + ",\"cmd\":\"start\"}"
        );
        printStatus();
        return ok;
    }
    if (sub == "radio") {
        // Which radio to run when both do not fit. No effect while both are on.
        arg.toLowerCase();
        if (arg != "wifi" && arg != "ble") {
            serialJsonPrintln("{\"ok\":false,\"error\":\"radio wifi|ble\"}");
            return false;
        }
        bool ok = e.pickRadio(arg == "wifi" ? RadioPick::WIFI : RadioPick::BLE);
        serialJsonPrintln(
            ok ? "{\"ok\":true,\"cmd\":\"radio\"}"
               : "{\"ok\":false,\"cmd\":\"radio\",\"error\":\"not enough memory for that radio\"}"
        );
        printStatus();
        return ok;
    }
    if (sub == "stop") {
        e.stop();
        serialJsonPrintln("{\"ok\":true,\"cmd\":\"stop\"}");
        return true;
    }
    if (sub == "status" || sub == "") {
        printStatus();
        return true;
    }
    if (sub == "list") {
        serialJsonPrintln(e.listJson());
        return true;
    }
    if (sub == "clear") {
        e.clear();
        serialJsonPrintln("{\"ok\":true,\"cmd\":\"clear\"}");
        return true;
    }
    if (sub == "filter") {
        arg.toLowerCase();
        if (arg == "high") e.setMinConfidence(Confidence::HIGH_CONF);
        else if (arg == "med" || arg == "medium") e.setMinConfidence(Confidence::MED_CONF);
        else if (arg == "low" || arg == "all") e.setMinConfidence(Confidence::LOW_CONF);
        else {
            serialJsonPrintln("{\"ok\":false,\"error\":\"filter high|med|low\"}");
            return false;
        }
        printStatus();
        return true;
    }
    if (sub == "report") {
        // Opt-in extra categories: `detector report networks|computers on|off`.
        String cat = arg; cat.toLowerCase();
        String st = arg2; st.toLowerCase();
        bool on = (st == "on" || st == "true" || st == "1");
        bool off = (st == "off" || st == "false" || st == "0");
        if ((!on && !off) || (cat != "networks" && cat != "computers")) {
            serialJsonPrintln("{\"ok\":false,\"error\":\"report networks|computers on|off\"}");
            return false;
        }
        if (cat == "networks") e.setReportNetworks(on);
        else e.setReportComputers(on);
        printStatus();
        return true;
    }
    if (sub == "hunt") {
        String argLc = arg; argLc.toLowerCase();
        if (argLc == "off" || arg == "") {
            e.hunt(nullptr);
            serialJsonPrintln("{\"ok\":true,\"cmd\":\"hunt\",\"hunting\":false}");
            return true;
        }
        uint8_t mac[6];
        if (!DetectorEngine::parseMac(arg, mac)) {
            serialJsonPrintln("{\"ok\":false,\"error\":\"hunt AA:BB:CC:DD:EE:FF|off\"}");
            return false;
        }
        if (!e.running() && toolBlocksDetector()) return false;
        e.hunt(mac);
        if (!e.running()) e.start();
        printStatus();
        return true;
    }
    if (sub == "stream") {
        arg.toLowerCase();
        if (arg == "on") streamEvents = true;
        else if (arg == "off") streamEvents = false;
        else {
            serialJsonPrintln("{\"ok\":false,\"error\":\"stream on|off\"}");
            return false;
        }
        serialJsonPrintln(
            String("{\"ok\":true,\"cmd\":\"stream\",\"stream\":") +
            (streamEvents ? "true" : "false") + "}"
        );
        return true;
    }
    serialJsonPrintln(
        "{\"ok\":false,\"error\":\"detector start|stop|status|list|clear|radio <wifi|ble>|"
        "filter <high|med|low>|report <networks|computers> <on|off>|hunt <mac|off>|stream <on|off>\"}"
    );
    return false;
}

void createDetectorCommands(SimpleCLI *cli) {
    Command cmd = cli->addCommand("detector", detectorCallback);
    cmd.addPosArg("sub", "status");
    cmd.addPosArg("arg", "");
    cmd.addPosArg("arg2", "");
}
