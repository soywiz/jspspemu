# Resolve controller, GE and peripheral imports across firmware versions

## Problem

The audit counted alternate firmware NIDs and driver libraries as unresolved, even for operations that were available under user names. Looking up the user name alone also missed GE hardware size, which was available only under the driver. New tests failed to resolve sceCtrl_driver and the backlight timeout.

## Change and references

- Bind the controller, power, impose and headset drivers to their existing modules. Keep a distinct GE driver class for existing state identities and route it through the same GE methods and context. Checked aliases against [PPSSPP's firmware table](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/HLETables.cpp#L258-L295), [controller table](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceCtrl.cpp#L695-L706) and [Jpcsp's handlers](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceCtrl.java#L459-L497).
- Keep guest backlight timeout in the module. Model ordinary games where HOME belongs to the system and no wired remote or headset is connected. USB capture remains independent. See [sceImpose](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceImpose.cpp#L131-L146) and [sceHprm](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceHprm.cpp#L31-L41).
- Report the [Jpcsp battery model](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/hardware/Battery.java) with 1800 mAh capacity, 12% low and 4% suspend thresholds. The previous low flag used an independent 22% cutoff. The WLAN coexistence query uses the configured memory size as the model hint.

## Verification and limits

All four focused tests, the build, 617 unit cases, 11 server checks and 26 PSP cases passed. The [tests](../../test/hle/umdTest.ts) check shared state, bad counts, bounded latch writes, GE errors, callback slots and battery results. Driver NIDs increase coverage without adding separate hardware instances. This models a console with fixed EDRAM and no analog headset detection. The battery thresholds and the model inferred from RAM are emulator assumptions.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
