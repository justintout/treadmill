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

## Hardware Verification (FITSHOW FS-BT-T4)
- [x] Verified `0x2AD4` raw readout (`0.6–3.8`, step `0.1`), `0x2ADA` events, `0xFFF1` vendor frames, and `0x2AD9` speed writes on physical `FS-D45BE9`
- [x] Auto-detected and fixed FITSHOW asymmetric mph-in-km/h speed command quirk (`0.6 → 0.7 → 0.8 → 0.9 → 1.0 → 1.5 → 1.6 → 1.7 → 1.2 mph` confirmed exact)
- [x] Surface live footstrike step count & cadence from `0xFFF1` bytes 11–12 in telemetry, sessions, exports, and 10K daily steps insights
- [ ] Test whether BLE remains discoverable while sleeping and whether `0xFFF2` vendor frames can wake the controller without the IR remote
