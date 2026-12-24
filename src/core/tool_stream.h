// Tool-screen mirroring + dedicated tool panels for the phone page.
//
// Two independent streams, both emitted as unsolicited JSON lines on
// serialDevice (see serial_json.h) from one low-priority task:
//
//   Screen mirror: the tft_logger draw-call binary log (same bytes the
//   WebUI /getscreen serves and renderTFT parses), base64-encoded.
//     {"ev":"screen","seq":n,"w":W,"h":H,"data":"<b64 binlog>"}  <=4 Hz,
//     only when the binlog changed (FNV-1a hash + size compare).
//
//   Tool panel: one radio owner at a time.
//     {"ev":"tool","tool":"<name>","running":true, ...data}  ~2 Hz
//     (sdr up to 5 Hz). Panels:
//       channel/sniffer/ble - direct engines owned by tool_stream.cpp
//       sdr/evilportal      - publish hooks inside the running Bruce
//                             tool; `tool start` only arms the panel,
//                             data flows once the tool is launched in
//                             its category menu.
//
// Arbitration (one radio owner):
//   - tool start stops the detector; detector start is refused while a
//     panel is armed/active (detector_commands.cpp checks
//     toolPanelArmed()).
//   - tool start is refused while a menu tool is running, EXCEPT
//     sdr/evilportal which arm against their running Bruce tool.
//   - Selecting a menu tool stops any panel (loopOptions dispatch and
//     the phone `menu select` path call toolPanelOnMenuSelect()),
//     except navigation labels and the labels on the way into the
//     armed sdr/evilportal tool itself.
#pragma once

#include <Arduino.h>
#include <vector>

// ---- screen mirror ----
bool screenStreamSet(bool on); // false only if the capture buffer OOMs
bool screenStreamGet();
// {"ok":true,"cmd":"screen.get","seq":n,"w":W,"h":H,"data":"<b64>"}
// Ensures tft logging is on first; if it was off, the log only holds
// SCREEN_INFO until the next redraw (same limit as WebUI /getscreen).
String screenGetJson();

// ---- tool panels ----
// name: sdr|channel|sniffer|evilportal|ble. On success err is empty,
// hint may carry launch guidance (armed but not yet flowing), and
// runningOut says whether data is already flowing.
// pick (signal only): wifi|ble, the radio to run when both do not fit.
bool toolPanelStart(
    const String &name, String &err, String &hint, bool &runningOut, const String &pick = ""
);
// Stop whatever panel is armed/active (idempotent). For sdr/evilportal
// with data flowing this injects Esc into the running Bruce tool
// (evilportal: Esc + "Exit Portal" menu selection).
void toolPanelStop();
// tool set <key> <value>; valid keys depend on the armed panel.
bool toolPanelSet(const String &key, const String &value, String &err);
// {"ok":true,"cmd":"tool.status","tool":"none|...","running":bool,
//  "detector":bool,"menuRunning":"<label>"}
String toolStatusJson();
String toolPanelName();   // "none" when nothing is armed
bool toolPanelRunning();  // data flowing / engine running
bool toolPanelArmed();    // any panel armed or active (detector gate)
// Menu dispatch hook: stop the panel unless this selection is pure
// navigation or the path into the armed sdr/evilportal tool.
void toolPanelOnMenuSelect(const String &label);

// ---- publish hooks (called from the running Bruce tools) ----
// SDR IQ spectrum: 128 bins 0..100 (downsampled from the 256-pt FFT,
// DC centered, same -60..0 dB window as the on-screen plot) + LO MHz.
// Cheap when no sdr panel is armed: one flag check + a 128 B copy, so
// the spectrum loop can call it every frame; freshness is timestamped
// either way so arming mid-run shows data immediately.
void toolPublishSdr(float freqMHz, const uint8_t bins[128]);
// EvilPortal state, published from its loop() (~4 Hz throttle there).
// creds are the captures from THIS portal session, password masked per
// bruceConfig.evilPortalPasswordMode exactly as saved to CSV. Local
// USB only -- never sent over the radio.
struct ToolCred {
    String ssid;
    String password;
};
void toolPublishEvilPortal(
    const String &ssid, int clients, int victims, const std::vector<ToolCred> &creds
);
// Portal exited / spectrum ended: mark the feed stale immediately
// instead of waiting out the freshness window.
void toolPublishEvilPortalEnded();
void toolPublishSdrEnded();
// Karma Attack dashboard, published from its loop (~1 Hz). A publish-hook
// panel like sdr/evilportal: armed by `tool start karma`, data flows once
// the Karma loop runs. Display/controls only -- no attack capability here.
struct KarmaStats {
    // Field names are deliberately short: karma_attack.cpp #defines many of
    // its state names (activeNetworks, pendingPortals, uniqueClients, ...) as
    // macros, which would rewrite a struct member of the same name there.
    uint32_t probes = 0, clients = 0, networks = 0, pending = 0;
    uint32_t queue = 0, beacons = 0, karmaResponses = 0, clones = 0;
    uint32_t portalsLaunched = 0, activePortals = 0, handshakes = 0, pmkid = 0;
    int channel = 0, hopIntervalMs = 0;
    bool autoHop = false, paused = false;
    String mode;        // PASSIVE|BROADCAST|FULL
    String bssid;       // current spoofed BSSID
    String tmpl;        // selected template name ("" if none)
};
void toolPublishKarma(const KarmaStats &s);
void toolPublishKarmaEnded();
// True once the page's `tool stop` asked the Karma loop to exit; the loop
// polls this and sets returnToMenu. Cleared on ended/re-arm.
bool toolKarmaStopRequested();
// Karma Options (slice 1b): the loop takes-and-clears these each iteration.
// channel: 1..13 (-1 none); hop: 0 manual / 1 auto (-1 none); pause: 0 resume / 1 pause (-1 none).
int toolKarmaTakeChannelReq();
int toolKarmaTakeHopReq();
int toolKarmaTakePauseReq();
