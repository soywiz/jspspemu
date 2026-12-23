# Bounded projected CLUT32 tiles at 4× in Rock Band Unplugged

## Problem

The Controls tutorial presented about one image per second while the PSP clock and audio advanced at normal speed. The game thread waited on the GE finish semaphore. A 2.32-second trace recorded two presentations and 473 synchronous canvas reads. Most expensive texture reads requested 1 MiB from `0x040cc000` as a 512 × 512 CLUT32 texture. Its projected strips sample only the 272 LCD rows. The unused tail overlaps an unrelated pending color target.

## Change and investigation

The same nearest-filtered projected strip checks used at 2× now qualify at 4×. They require the unit projection, a planar pair of edges, LCD-aligned vertical coordinates, regular texture coordinates and no mipmaps. Linear sprite reduction still only qualifies at 2×. PPSSPP `ee224a78` uses framebuffer and CLUT format matching in `GPU/Common/TextureCacheCommon.cpp`. Jpcsp `00ac4d6d` considers native indexed sampling in `VideoEngine.java`. Here the required change is to the existing WebGPU fast path's scale condition.

## Verification

The 4× test failed before the change by reading the adjacent framebuffer. It passes now. Coverage also confirms that vertical offset, a strip beyond row 272, linear filtering and the 4× RGBA reduction still use their conservative path. Build, 654 unit tests, 12 player/server tests and 19 PSP graphics cases passed.

A 4× Chrome retest of slot 1 averaged 37.4 FPS over 8.5 seconds and showed the tutorial animation advancing. An instrumented run measured 92 presentations over 2.5 seconds. The majority of readbacks are gone. Remaining readbacks come from the filter margin of a different RGBA texture and CPU byte reads from the scratch target. Song play and full-speed rendering remain to be verified.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
