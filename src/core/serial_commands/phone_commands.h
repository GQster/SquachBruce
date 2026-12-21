#ifndef __SERIAL_PHONE_CMD_H__
#define __SERIAL_PHONE_CMD_H__

#include <SimpleCLI.h>

// Phone-page (USB) JSON API: sys / menu / files / cfg commands.
// Full protocol documented in docs/DETECTOR.md.
void createPhoneCommands(SimpleCLI *cli);

// Shared with the legacy `settings` command so `settings get|set|...`
// speaks the same JSON API as `cfg get|set|...`.
bool phoneCfgDispatch(const String &sub, const String &a1, const String &a2, const String &a3);

#endif
