# Silent Hill Origins — keep the road shadow in depth padding

## Reproduction

In the European game ULES00869, start a new game, skip both intro scenes, run right from the truck and stop at the first rear camera angle. A black rectangle covered the road under the character. The [earlier investigation](2026-12-20-origins-house-reproduction.md) rebased the destination but still read 4,096 copies of `0xffff`.

## Investigation

A trace of the GE worker in Chrome showed the complete sequence.

1. The game draws a silhouette into a 128 × 128 area of RGBA8888 at `0x0404c000`. Six through sprites filter it into RGB565 at X 960–1023, rows 0–63 of a 1,024-pixel pitch starting at `0x04020000`. The host attachment stops at column 511.
2. The scene overwrites depth at offset zero, stride 512, with a scissor ending at X 479. With 4 KiB eDRAM translation, the mirror interleaves 16-pixel runs from paired rows. The last 32 unused columns in each depth row correspond to the final 128 bytes in each 2,048-byte physical row. Publishing every column as depth erased the sprite strip.
3. The next projected strip samples `0x04020780`, exactly that 128-byte suffix. It picked up a constant depth clear.

[PPSSPP's framebuffer sizing](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/FramebufferManagerCommon.cpp#L280-L302) distinguishes pitch from drawable size. [Jpcsp's software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/BaseRenderer.java#L199-L207) keeps separate scissor bounds and framebuffer pitch. The [hardware depth layout recorded in PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/DepthSwizzle.h#L22-L39) agrees with JSPspEmu's mirror-3 mapping for this RGBA8888 scene.

## Change

Rebase the rightmost RGB565 sprite strip into the attachment and limit its width to the remaining pitch. Track the maximum depth scissor across the submission. Publish strided ownership for aligned bank halves and skip untouched columns when downloading full spans or partial tails. Require full ownership for the contiguous depth texture shortcut. Other translation layouts retain the prior fallback. No game-specific checks are involved.

## Verification

The [wide sprite test](../../test/gpuEdgesTest.ts) originally read the guard word `0xcafe` at the first pixel. The [independent depth test](../../test/gpuTest.ts) got `0xffff` where a green `0x07e0` texel should have survived. The tests now cover 1× and 4× drawing, both strip edges, adjacent pixels, a subsequent GPU texture capture without a forced download, a RAM flush and partial banks. One initial guard assertion incorrectly expected depth in the physical bank gap after the last row. Comparing with the translated address corrected that expectation.

Chrome now captures a 64 × 64 RGB565 color strip with 56 distinct values, 3,781 black pixels and 138 white pixels in the sampled frame. The rectangular shadow is gone.

The build, 621 unit tests, 11 server checks, 79 standalone WebGPU cases and all 114 distinct selected PSP GPU tests passed. The generated list ran DXT5 twice and ended with a bare `gpu/` argument. The runner correctly rejected that directory as an invalid test path. Removed it and the duplicate from the follow-up selection. Other scissor alignments and cases where two writers share a single 16-pixel run still need separate coverage.

## Screenshots

The same persistent road slot at 4× in Chrome, captured from the presented surface about 1.7 seconds after requesting restore. Fog and character animation advance between samples.

![Before, the road under the character has a rectangular black patch](images/2026-12-23-origins-shadow/before.png)

![After, the shadow is confined to the character's feet](images/2026-12-23-origins-shadow/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
