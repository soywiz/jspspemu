# Restore savedata bind status on successful loads

## Problem

After a normal save and restart, Gran Turismo (Europe, v2.00) warned in Spanish that its own data came from another system. The files were present. AUTOLOAD returned success with 4057 bytes, but the bind field at offset 0x34 stayed zero.

## Investigation

The game reads the WLAN address. Reusing the same emulated address on a cold boot reproduced the warning, so I left network settings unchanged. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/kernel/types/SceUtilitySavedataParam.java#L117-L119) documents the field and returns 1 for a successful load. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/SavedataParam.cpp#L660-L672) writes 0x3fd after a successful load. That matches the PSP file-list trace and the value jspspemu already returned for FILES.

## Change

Write bind when a load, a file read or a file list completes successfully. Preserve the caller’s field on failure, cancellation and writes. The data and result checks are unchanged.

## Verification

The new load assertions failed twice before the change with 0 instead of 1021. The build, 445 unit tests, server check and 19 PSP savedata tests passed. Rebooted the same ISO from the existing test stick in headless Chrome with the default network configuration. The game loaded the profile without a retry prompt and showed day one, 100000 credits and the Pontiac Vibe GT in the garage. No migration or save rewrite was needed. Save compatibility with other devices has not been tested.

## Screenshots

Same stick, ISO and default 2× renderer. The original boot stops at the warning. The fixed boot continues through the introduction to the main menu after Start.

![Before, Gran Turismo startup using the same profile](./images/2026-12-20-savedata-load-bind/before.png)

![After, Gran Turismo startup using the same profile](./images/2026-12-20-savedata-load-bind/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
