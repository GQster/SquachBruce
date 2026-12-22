// Host stub for modules/ble/ble_common.h - the BLE address helpers are
// counted so lifecycle tests can assert the detector uses/restores the
// random address around a scan.
#pragma once

inline int g_randomScanAddrCalls = 0;
inline int g_restorePublicAddrCalls = 0;

inline void stopBLEStack() {}
inline void bleUseRandomScanAddress() { g_randomScanAddrCalls++; }
inline void bleRestorePublicAddress() { g_restorePublicAddrCalls++; }
