# Start GPS applications without a position fix

## Problem

Go!Explore reached configuration after language selection and then displayed an unimplemented-function popup for `sceUsbGpsOpen` (`0x9F267D34`). The disc imports four GPS receiver functions.

## Change

Register the PSP receiver functions to open, query state, read records, and close. A closed receiver reports off. An open receiver without a positioning source reports that it is searching and returns empty fix and satellite records. The module validates both output buffers before writing either record and accepts null for omitted records. The host browser is never asked for a location by these functions.

The PSP state values and output layouts were checked against [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/HLE/sceUsbGps.cpp) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUsbGps.java). Those implementations provide sample fixes on platforms without location data. This implementation keeps the receiver in its activating state without a fix source.

## Verification

- The regression initially failed to find `sceUsbGps`. The registered imports, receiver state changes, empty record bounds, and invalid pointer handling passed after the change.
- All 701 unit cases and 12 isolated-server cases passed. The browser build succeeded.
- In Chrome with WebGPU at 4×, the same Spanish and Portuguese disc completed setup without the missing-function popup. It opened the Madrid map from the disc, responded to panning and view changes, and displayed the waiting-for-GPS status. The guest clock reached 100% of real time during a 4.1-second pan in 2D after the map had loaded. A preceding sample that included a view change ran at 86%.
- Moved the disc from `@untested` to `ingame`. Live positioning and GPS-guided navigation remain unimplemented.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
