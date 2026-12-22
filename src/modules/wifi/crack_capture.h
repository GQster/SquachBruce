#pragma once
#include <Arduino.h>
#if !defined(LITE_VERSION)
// WiFi handshake/PMKID capture for the phone page Crack tab: AP scan,
// targeted promiscuous capture with opt-in deauth, hashcat .hc22000
// export. Serial dispatch lives in phone_commands.cpp; protocol docs in
// docs/DETECTOR.md.
String crackScanJson();
bool wifiStaBringUp(String &err);
bool crackStart(
    const String &bssid, const String &ssid, int channel, bool deauth, String &err
);
void crackStop();
bool crackRunning();
void crackDeauthSet(bool on);
String crackStatusJson();
String crackEventJson();
String crackExportJson();
#endif
