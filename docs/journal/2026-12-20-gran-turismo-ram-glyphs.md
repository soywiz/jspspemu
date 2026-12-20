# Preserve glyphs reused by GE transfers in Gran Turismo

## Problem

The European v2.00 main menu drew the icons but the labels, credits and ticker repeated the same letter. In a single frame, 100 small draws shared a T4 texture at 0x08CF6930. There were 2,000 TRXKICKs and 32 distinct images when inspected at batch creation. By submission all those draws pointed into the same mutable 1,024 RAM bytes. Changing fonts or the WebGPU hash would have been too late.

## Change

Index queued texture views for main RAM and VRAM separately, on demand. Before a linear RAM transfer overwrites a queued texture, preserve the current bytes of overlapping views, including mip levels. Share identical snapshots for that transfer, then remove fully detached single-level draws from the candidates. Keep the existing barrier for render-target conflicts, VRAM sources and non-linear ranges. There are no title or address checks.

[PPSSPP block transfers](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUCommon.cpp#L2440-L2465) account for stride, origin and the last row. [Jpcsp's transfer handler](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3410-L3478) also tracks runs of transfers. Forcing a complete submission on each upload would split this scene thousands of times.

## Verification and risks

The new RAM reuse regression observed 3 instead of 1 before the fix. With the change, four queued draws retained 1, 1, 2 and 3. Build, 443 unit tests, the isolated server check and 15 PSP GPU tests passed, including blocktransfer, overlap, invalid and mirrors. Chrome restored slot 1 and rendered readable Spanish labels at 59–60 FPS. The single-player screen also rendered distinct letters. These are menu checks only. The destination range conservatively includes row gaps, so a transfer can still copy more data than strictly needed.

## Screenshots

Same first menu selection at 2× in Chrome, before saving and after loading the same slot. The ticker moved during capture. Both screenshots use the previous bundled fonts.

![Before, Gran Turismo main menu with the first icon selected](./images/2026-12-20-gran-turismo-ram-glyphs/before.png)

![After, Gran Turismo main menu with the first icon selected](./images/2026-12-20-gran-turismo-ram-glyphs/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
