# Avoid downloading superseded depth on translated eDRAM banks

## Evidence

In the first snowy street in Silent Hill Shattered Memories (ULES01352), the GE worker spent 967 ms in 266 synchronous downloads over 27 frames in 1.82 s. Several originated in `storeDepth` replacing earlier passes. The game uses 0x1000 address translation. Our existing fast depth path assumed 0x400.

## Change

- `src/core/gpu/webgpu/framebuffer.ts` now defers complete physical spans for contiguous depth writes at supported nonzero translation sizes. Each span retains the same snapshot until overwritten or read. Whole banks are handled together and the partial ends follow the bank swap. Disjoint pixels remain intact.
- A 272-row, 512-wide depth plane occupies 0x44000 bytes. With 0x1000 translation, its final 0x4000 bytes land at offset 0x48000. Replacing the enclosing 0x50000 would corrupt the gap and the next color target at 0x4c000. A first draft also mapped whole banks using their first translated byte, losing the low half. Comparing every physical word exposed that error.
- PPSSPP cde820ca `Core/HLE/sceGe.cpp` confirms the accepted translation sizes. Jpcsp 00ac4d6d `sceGe_user.java` tracks width without converting addresses. Used the existing mirror-3 mapping in `Memory.mapVramAddress` for the actual byte order.

## Verification and limits

- The new `test/gpuTest.ts` case initially forced a download before any guest read. It now checks zero early downloads, snapshot lifetime, translated bytes, untouched padding and a nonzero offset across five layouts.
- Build, 400 unit tests, server check, 38 standalone WebGPU tests and 16 graphics PSP autotests passed.
- Compared in the same live Chrome worker by replacing just the depth storage methods with their compiled versions. The stationary view progressed from 27 frames in 1.82 s to 48 in 2.40 s (about 15 to 20 FPS). Downloads per frame fell from 9.85 to 7, and color uploads from about five to two. These short samples include animation and host load.
- Noncontiguous strides and sub-translation writes retain the conservative path. Only complete default banks use the existing texture conversion shader. Other downloads remain in texture capture, color restore and GE copies.

## Screenshots

The same parked truck at the initial walking prompt. Snowfall and flashlight movement continue between captures. No visual difference is intended.

![Before, Silent Hill first street and flashlight](./images/2026-12-20-translated-depth-overwrites/before.png)

![After, Silent Hill first street and flashlight](./images/2026-12-20-translated-depth-overwrites/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
