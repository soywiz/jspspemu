# Keep Peace Walker's channel lookups on the GPU

## Problem

The European release reached the title, accepted a new player name and completed the required system data installation on the isolated virtual Memory Stick. I skipped the optional radio data, advanced through the prologue and moved Snake in the beach tutorial. Some transitions stayed black for several seconds while loading. Waiting at the title without input made the initial startup check inconclusive.

The tutorial spent about 173 ms per second downloading a color snapshot. The GE sampled a 64 × 64 RGBA8888 effect at `0x040a2000` as CLUT32 with shifts of 0, 8 and 16, followed by direct RGBA sampling. The first indexed sample in `OptimizedBatch` forced a synchronous read of 16 KiB and retired the shared snapshot.

## Change

Generalized the [depth palette shader](2026-12-20-revelations-depth-palette.md) to accept a source word offset and explicit row bound. Each draw keeps its palette, mask, shift and start index. An intact, linear color view can now use the same path directly from the packed 512-pixel rows. Saved batches still contain the original guest indices. [PPSSPP pairs CLUT32 with RGBA8888 framebuffers](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L1386) and [Jpcsp distinguishes native lookups from CPU decoding](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6370).

## Verification

Loaded isolated slot 4 at 2× and compared 16 one-second samples after warm-up. The same 13 sampled frame hashes through frame 450 matched, including five PNGs that compared byte for byte.

| Metric | Before | After |
| --- | ---: | ---: |
| GPU downloads per second | 19.56 | 0 |
| Download time per second | 173.31 ms | 0 ms |
| GE list processing per second | 415.63 ms | 237.31 ms |
| CPU draw sync wait per second | 92.68 ms | 32.78 ms |
| Presented FPS | 19.66 | 19.74 |
| Guest clock | 98.4% | 99.1% |

The unit regression failed to capture a resident CLUT32 view before this change. It checks row offsets, incomplete views, invalidation and saved words. The new WebGPU test compares four simultaneous channel lookups against the CPU decoder with a masked palette and alpha handling. The build, 356 unit tests, 29 standalone GPU tests and 18 PSP graphics cases passed.

After loading the same slot in the production build I moved Snake, exited training and reached the next cutscene. The disc moved from `0. no-boot` to `ingame`.

## Remaining risk

Partial, stale, swizzled and mipmapped inputs still use the CPU fallback. The tutorial ran near 20 presentations per second at full guest speed. Later missions, online play and optional audio installation remain untested.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
