# Apply a CLUT16 palette to resident GE depth

## Problem

The [campaign movie](2026-12-20-revelations-audio.md) now leads into the ship battle. The sword tutorial sampled the high byte of every 16-bit depth value at `0x04710000` through a 32-bit palette. The PSP draw used eight vertical strips. Each frame downloaded a snapshot and gathered 512 × 512 texels across 32-byte eDRAM runs, even though the depth plane was already in the right order for mirror 3.

## Change

The WebGPU renderer now recognizes an intact, full-width depth write at the base of its linear mirror. A compute pass applies the captured palette, offset, mask and shift to the packed native depth samples. The output supplies the existing texture sampler, including bilinear filtering. The two extra rows in this case still come from RAM. Reading a batch to save a state returns the original indices.

[PPSSPP routes depth textures through a palette shader](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L2738). [Jpcsp checks for native CLUT support before expanding 16-bit indices](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6359). Applying the existing physical-depth decoding path would permute the banks twice. The narrow path excludes physical, swizzled, mipmapped, wrapped and partially overwritten views.

## Verification

The unit regression failed to capture a resident texture on the previous build. It checks deferred reads, every saved index, the margin, and rejection after a CPU write. A Metal test compared all 65,536 possible depth values and two extra rows against the CPU decoder with two different palettes queued together. All pixels matched. The build, 352 unit tests, 23 PSP graphics cases and 27 standalone WebGPU checks passed.

For the same slot 5 battle, 2× render scale and 16 one-second samples after warm-up, the GE results were as follows.

| Per wall second | Before | After |
| --- | ---: | ---: |
| Snapshot downloads | 23.62 | 1.69 |
| Time downloading | 223.61 ms | 17.68 ms |
| Time uploading color rows | 76.62 ms | 4.50 ms |
| GE list processing including nested work | 817.43 ms | 517.57 ms |
| Presented frames | 23.76 | 23.94 |

The PSP CPU worker still spent about 940 ms per second in the main game thread. The lower graphics cost alone did not materially change the frame rate. Full-frame hashes differed between live runs. The third presentation differed by 0.072% normalized RMS, with greater differences as animation timing diverged. The exact comparison above covers the isolated conversion.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
