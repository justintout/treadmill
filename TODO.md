# Treadmill Controller TODO

## Resolved in Code
- [x] Fix `disconnect()` missing parentheses on `gatt.disconnect()`
- [x] Read Supported Speed Range (`0x2AD4`), Fitness Machine Feature (`0x2ACC`), and Device Info (`0x180A`) on connect
- [x] Subscribe to Fitness Machine Status (`0x2ADA`) and Control Point indications (`0x2AD9`)
- [x] Detect FITSHOW `0xFFF0` vendor service and expose wire-level BLE diagnostics + raw hex sender + mph-in-km/h scaling toggle in Base view
- [x] Fix Training Status (`0x2AD3`) flag bit-0 parsing
- [x] Unblock app startup when Web Bluetooth is unavailable; add built-in Virtual FTMS Simulator
- [x] Support user-selectable Imperial / Metric units with metric internal storage
- [x] Fix incremental MET calorie accumulation and save calculated calories + partial sessions on disconnect
- [x] Fix Service Worker offline caching for Parcel hashed bundles and GitHub Pages subpaths
- [x] Layer toggleable Consumer PWA App view ("Stride") over shared `AppController`

## Hardware Verification Needed (FITSHOW FS-BT-T4)
- [ ] Verify `0x2AD4` raw readout and `0x2ADA` events on physical walking pad in the BLE Diagnostics panel
- [ ] Test both "Standard FTMS (km/h)" and "FITSHOW quirk (mph value in km/h field)" speed scaling modes against physical belt
- [ ] If physical treadmill still ignores `0x2AD9` speed writes, inspect `0xFFF1`/`0xFFF2` vendor frames using the raw BLE diagnostics panel or Wireshark/nRF Connect
