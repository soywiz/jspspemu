# Avoid a worker round trip per pixel during in-place VRAM conversions

## Problem

The European MX vs. ATV Reflex profile screen paused for 26.9 s when creating a profile and 26.6 s when loading one. The interval was measured from opening Media/Utility/Back.raw to the next sceDisplaySetMode. The guest at 0x08a55280 converts a 480×272 background using a 32-bit load and a 16-bit store per pixel. The CPU profile had 1,783 of 2,006 samples in wait. Access messages accounted for 23.93 s of loads and 2.21 s of stores. GPU-owned padding kept the 4 KiB pages marked pending even though the game had written every visible pixel.

## Change

The GE worker already grants deferred stores when no list can access memory until the next request. In that state, after resolving a read, it now also reports the end of the contiguous CPU-readable interval. Memory bounds that interval by every pending snapshot and its sorted overwritten ranges. GeListClient reuses the result for loads inside that interval, keeps tracking stores, and drops permission on the next send. Active lists retain the synchronous path. No speculative read of the neighboring live pixels is required.

PPSSPP cde820ca0632f70551369189e8f29146da5858c1 tracks framebuffer freshness and range transfers in GPU/Common/FramebufferManagerCommon.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 uses direct masked word access in src/jpcsp/memory/FastMemory.java. Our separate worker needs its own ownership check.

## Verification

- The new test in test/gpuTest.ts went from 36 worker requests to three for three rows. It verifies converted halfwords, live padding, and a later GPU replacement. The build, 465 unit tests, both player/server tests and 26 PSP GE, rendering and transfer cases passed.
- Restarted in Chrome with JS, both workers and 4× rendering. Loading the same ABC profile took 135 ms between those markers and 200 ms to the first savedata lookup. The conversion required 273 load requests and zero halfword store requests, down from 130,560 of each. The selector showed the profile and it loaded into the quick race menu.
- Slot 1 restored the Concord race. Holding Cross at 4× gave 78 final blits in 5.149 s, still about 15 FPS. The change addresses the profile pause. The race has separate GPU dependencies.
- An earlier prototype preserved the CPU writes to the last 64 bytes of each row during the fog pass. It merely shifted the download to a later indexed depth or exposure read. With matched race input the counts stayed at 78 blits in 5.100 s vs 78 in 5.137 s, and 311 vs 312 full 512×544 reads. I discarded that patch.

## Limits

The bound stops conservatively at a pending snapshot even if a more detailed strided check would prove a longer span. Future paths that resume GE work must continue to revoke the grant before execution.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
