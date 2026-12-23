# Share PSP display state between user and driver libraries

## Problem

The PSP reference inventory had five unresolved sceDisplay exports including Dante's Inferno's hold import. It also reported the full driver table missing. The existing getters always returned the boot brightness and resume mode.

## Change

Route the driver alias to the same [display module](../../src/hle/module/sceDisplay.ts). Track hold, resume and brightness. Retain the old boot values when reading older snapshots. Register the type 1 panel ID and the firmware 6.60 wait-with-callback, hold and resume aliases.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceDisplay.cpp#L1484-L1526) stores both modes, reads back brightness and reports the LCD identifier. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceDisplay.java#L2043-L2055) also checks the level and sync mode. Use its explicit errors and preserve the previous setting on rejection.

## Verification and limits

The initial alias test failed at module lookup. Cross-library round trips, rejected arguments, the panel ID and the callback wait with dispatch suspended now pass. The audit lists zero missing candidate registrations for both names. The build, 611 unit tests, 11 server checks and 58 PSP cases including all 13 enabled display tests passed.

The display values model firmware state. They do not control the host panel, emulate a physical hold switch or establish complete kernel privilege behavior. The boot stall was separately resolved by reporting system status.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
