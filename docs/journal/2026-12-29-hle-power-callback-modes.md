# Preserve pending PSP power callback events

## Problem

Games register power callbacks during startup. A later battery update could overwrite an unread switch request, and the suspend path waited for every pending callback regardless of its slot mode. The driver aliases also applied the user-slot limit to kernel callers.

## Change

Power slots now preserve pending one-off events while propagating the latest continuous battery and power flags. Releasing the virtual switch sends the release notification and sends the separate suspend request when the switch mode enables it. A transition waits only for slots with a nonzero callback mode and an undispatched transition notification. The user and 6.60 driver mode exports share this logic and validate slot ownership and pointers. Kernel callers can explicitly register slots 16–31.

PPSSPP and Jpcsp describe the common user registration path. The null mode handlers in the pinned PPSSPP table do not specify their behavior. The uOFW 6.60 source documents the per-slot event accumulator, the default mode, the kernel slots, and the driver aliases. [uOFW power callbacks](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/power/power.c#L743) · [uOFW driver exports](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/power/exports.exp)

## Verification

Six guest regressions reproduced lost flags and user access to a kernel callback before the change. They verify the corrected notification counts and flags, cancellation, save and restore, and the distinction between busy and default modes on the JavaScript dynarec, interpreter, and Wasm.

An initial enlargement of the user slot buffer rejected a state encoded by the previous build. The persistent decoder binds the fixed-size buffer to the current launch. Keeping the original buffer and storing kernel slots separately let the new build restore the legacy state, deliver its pending slot 15 notification, and add an independent slot 16 callback afterward.

The build, 1,468 unit checks, and 14 local server checks passed. The six PSP power, clock, and volatile memory captures passed on each CPU backend. An early unit run exposed a null thread in the direct UMD test harness. Calls without a guest thread now use user-slot validation and preserve the existing return codes.

A startup trace on the currently built dynarec recorded Valkyria Chronicles II registering callbacks in slots 0 and 1 through its own guest imports. The trace did not exercise a suspend cycle in that game. The same observer recorded successful VBlank subinterrupt registrations in Jeanne d'Arc at slot 15 and Valkyria Chronicles II at slot 0. Those paths showed no resident driver permission failure during startup.

The audit still lists 526 pending pairs in 102 libraries, with 290 explicit unimplemented registrations, 236 partial implementations, and zero missing registrations in the reviewed set. Physical Syscon sources and callback masks remain open.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
