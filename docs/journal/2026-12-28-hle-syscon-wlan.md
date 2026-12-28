# Implement Syscon WLAN state and callbacks

## Changes

- Implemented the signed switch override, WLAN power control, switch and power queries, and callback registration in `sceSyscon_driver`. Guest callbacks receive the changed value, the registered argument, and the original GP through the virtual GPIO interrupt.
- APCTL and Adhocctl share the radio state with `sceWlanDrv`. Disabling the virtual radio cancels pending scans and associations, closes active connections, and rejects new operations while it is off.
- Added the original and firmware-remapped NIDs for the six export families, plus the single switch override NID. Five entries in the pinned Jpcsp comparison appear under its `sceSyscon` Java class. Firmware exports place them in `sceSyscon_driver`. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html) [Syscon implementation](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c)

## Verification

- The guest test initially failed at the missing switch callback import. It now checks the signed override, the default switch state, both callbacks and GP, radio shutdown during an association, scan rejection in both network libraries, and callback removal.
- The build, 919 unit tests, and 12 local server tests passed during development. `net/adhoc/apctlinit`, `net/adhoc/adhocctl`, `net/inet/apscan`, and `net/inet/offline` passed on the JIT and interpreter.
- After incorporating the concurrent Wasm RAM change, the build, 920 unit tests, and 12 local server tests passed. All four PSP captures passed again on each backend. The Wasm data cache and cache instruction captures passed.
- WLAN status changes are published at virtual scheduler boundaries. Power rail timing and interrupt timing on physical hardware remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
