# Keep partial depth banks resident during a race

## Problem

In the Concord race in MX vs. ATV Reflex, a 64-wide depth target at 0x046cc000 had a scissor ending at row 62. The 63 rows occupied 7,168 bytes of complete translation blocks and 896 bytes in the next one. Treating the entire physical window as a single pending write forced the preceding 512-wide target to be resolved immediately.

## Investigation and change

A temporary browser probe excluded the small depth store. The first run was misleading because restoring slot 1 recreated the renderer. After attaching to the live renderer I saw one fewer 512×544 download per frame. Excluding a depth store loses guest data, so I removed that probe.

In `src/core/gpu/webgpu/framebuffer.ts`, reuse the existing full-block path for complete rows and partition the tail in physical address order. Mirror 3 maps 32-byte runs to different parts of a block. Retain the snapshot for each contiguous group and only replace the bytes in that group. Snapshot data stays in GE row order. The physical mapping is fixed at submission. Unaligned and unsupported layouts retain the previous path.

PPSSPP cde820ca0632f70551369189e8f29146da5858c1 validates the translation widths in Core/HLE/sceGe.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 stores the width in sceGe_user.java. The word-by-word check uses the emulator's mirror-3 mapping, including gaps and a second replacement.

## Checks and limits

- The extended regression in test/gpuTest.ts first reported one unexpected download. It now verifies the 64×63 target, a single row at a nonzero offset, and additional 16- and 128-wide cases. Every word in the region is checked after readback and both snapshots must be released.
- Restored slot 1 in Chrome at 4× and held Cross. Before, 78 final blits in 5.149 s and 313 reads of 512×544. After, 86 blits in 5.104 s and 258 such reads. The depth-store stack disappeared. Scene color, fog and exposure still cross the GPU boundary. These short runs give about 15.1 and 16.8 FPS. Classified as slow.
- Build, 465 unit cases, two player/server cases, 53 standalone WebGPU cases and 33 PSP graphics and display cases passed, including eDRAM swizzle and transfer mirrors.

## Screenshots

Slot 1 on the Concord grid at 4×. The timer differs by one hundredth of a second. The aim is to preserve the same image while eliminating a download.

![Before, MX vs. ATV Reflex on the Concord starting grid](./images/2026-12-21-mx-depth-tail/before.png)

![After, MX vs. ATV Reflex on the Concord starting grid](./images/2026-12-21-mx-depth-tail/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
