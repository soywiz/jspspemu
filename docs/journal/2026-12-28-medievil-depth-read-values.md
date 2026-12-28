# Trace the depth values MediEvil uses in Dan’s Crypt

## Problem

[The earlier comparison](2026-12-28-medievil-ppsspp-depth-comparison.md) found that PPSSPP reaches 60 FPS at 4× without the blocking depth download seen in JSPspEmu. It did not establish what values the game receives or whether omitting the download preserves the game’s inputs during movement.

## Investigation

- The European disc issues 256 `lhu` reads per iteration, starting at `0x44358000`. This is a 16×16 square with a 128-byte row pitch. JSPspEmu maps its first word to physical eDRAM `0x0415a040`. The instruction at `0x09c2e408` in our load masks the word with a table entry and writes the result to main RAM. In the PPSSPP load it is at `0x09c2d408`. The mask table uses `0x0000` and `0xffff`.
- Built PPSSPP v2.0.2 (`facf1f401c5`) locally and logged the interpreter’s halfword loads and the game’s mask. The release executable denied LLDB attachment, so the trace came from the local source build. The local headless link needed the three optional PNG encoding settings removed from its debugger screenshot utility. That utility was unused in the test. The debugger server stayed off.
- Replayed one eight-second analog sequence from the same PPSSPP state near the doorway. Default Metal at 4× returned zero for all 120,576 observed loads. Software rendering at 1× returned 3,972 nonzero values out of 122,880 loads, with 2,154 surviving the game’s mask. Forcing PPSSPP’s CPU depth raster in Metal and restricting it to this 64-pixel-stride target returned 4,072 nonzero values out of 123,136, with 2,194 surviving. These interpreter captures compare guest values and behavior. [PPSSPP’s hardware depth mirror handling](https://github.com/hrydgard/ppsspp/blob/v2.0.2/Core/MemMap.cpp#L101-L110) · [CPU depth raster selection](https://github.com/hrydgard/ppsspp/blob/v2.0.2/GPU/Common/DrawEngineCommon.cpp#L1727-L1742)
- The default Metal trace confirms that the game still reads emulated VRAM. It avoids transferring the GPU depth result in this scene. The differences with software rendering rule out assuming a constant zero is equivalent to the PSP’s depth input.
- The headless Metal JIT processed eight emulated seconds in 1.576 s on the default path and 1.163 s with the restricted CPU raster. These are one-off, unpaced offscreen runs with different numbers of flips. They show headroom in the native reference and do not establish an on-screen timing or the isolated CPU raster cost.

## JSPspEmu measurement

- Reloaded the isolated Chrome state before each sweep, with both workers, the JavaScript dynarec and 4× rendering. The real load returned 34 nonzero values out of 120,106. Four survived the mask. Temporarily returning zero for those address runs raised presentations from 469 in 9.928 s (47.24 FPS) to 464 in 7.798 s (59.50 FPS). The input was scheduled by emulated vblank. Starts and endpoints vary by the polling interval. The test establishes the performance available from avoiding the wait. The zero substitution was removed.
- The GE trace identified an untextured, flat-shaded triangle pass in a 16×16 scissor on a 64-pixel-stride depth target. It follows a through-sprite clear and uses `GreaterOrEqual` depth comparison, no stencil, and a lit vertex alpha test greater than zero. A conservative bounding box ruled out none of the 232 batches that reached WebGPU in a separate probe. Clipping had already discarded 95 other batches. Bounding boxes alone would leave most reads in the critical path.
- Audited a temporary CPU depth rasterizer against the same WebGPU download buffers. Overwriting pixels in draw order gave errors as large as 5,840 at the 4× pack shader’s sample position. Keeping the greater depth reduced the maximum error to one. In that run the CPU projected and rasterized 455 candidate passes in 70.3 ms total. Across 146 downloads and 37,376 sampled pixels, the 4× sample position separated zero and nonzero coverage identically and disagreed on 200 nonzero depth values. The native pixel center disagreed on coverage in 135 cases compared with the current 4× renderer. That comparison measures agreement with WebGPU, so it cannot determine which sample matches real PSP hardware. The test did not change the values returned to the game.
- In a further run at the 4× sample position, affine interpolation reduced the differences from 172 (fixed-point plane) to 23 (floating-point plane) across the same 39,936 samples. All 23 differed by one. This narrows the remaining GPU comparison to interpolation or rounding and keeps the separate PSP accuracy check necessary.

## Remaining work

Validate the offscreen raster’s depth interpolation and draw order against PSP graphics tests, then publish the verified native rectangle to shared eDRAM before the load. The GE worker must preserve neighboring pixels and order that publication with guest stores. Recheck sustained 4× speed with real depth values along the route, in other rooms and under motion. MediEvil remains in the slow tier.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
