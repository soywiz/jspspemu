# Read translated depth windows on WebGPU

## Problem

The first street in Silent Hill Shattered Memories uses a 64 by 64 RGB565 texture at 0x04020780, in the last columns of a 1024-pixel pitch. The snapshot covered the sampled pixels, but capture fell back to a guest memory read. Restoring overlapping color also read depth back. Both paths only understood complete banks with 0x400 translation.

## Change and investigation

- Track the original translation, stride, base and row count across the physical spans of one depth snapshot in `src/core/gpu/webgpu/framebuffer.ts`. Compute the bank permutation on WebGPU when sampling or restoring. Select by the final sampled byte instead of requiring padding after the last row. Preserve the inverse mapping for deferred reads even if the guest changes the translation.
- PPSSPP cde820ca `Core/HLE/sceGe.cpp` accepts four nonzero widths. Jpcsp 00ac4d6d tracks the setting in `sceGe_user.java`. Compared each shader output against the emulator's mirror-3 addressing.
- The new texture case initially returned no resident source. A proposed negative case with a width larger than the pitch was invalid because `sampledWidth` already caps width at the pitch. Used a 96-pixel pitch to exercise the actual WebGPU row-alignment restriction instead.

## Verification and limits

- Build, 401 unit tests and the server test passed. The regression checks both the offset window and the disjoint tail, skips the untouched gap and compares the bytes after switching translation. All 42 standalone WebGPU and 16 graphics PSP tests passed.
- Replayed from the same test profile, repeated the questionnaire and waited at the first walking prompt. The texture at 0x04020780 stayed resident in 10 of 10 observed captures. The GE worker presented 54 frames in 2.46 seconds with 218 downloads (about 22 FPS and four downloads per frame). Previously it presented 48 in 2.40 seconds with 336 downloads (20 FPS and seven downloads per frame). These are short local measurements.
- Unaligned pitches, overwritten regions and unsupported layouts keep the fallback. The remaining reads involved a combined indexed surface, a GE transfer and the end of a color texture.

## Screenshots

Same camera and settings before moving. Snow and idle animation differ slightly. The picture should stay unchanged.

![Before, Silent Hill first street and flashlight](./images/2026-12-20-translated-depth-windows/before.png)

![After, Silent Hill first street and flashlight](./images/2026-12-20-translated-depth-windows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
