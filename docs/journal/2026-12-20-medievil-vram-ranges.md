# Track consecutive VRAM writes without walking unrelated intervals

## Problem

The [display padding change](./2026-12-20-medievil-display-padding.md) held 30 FPS throughout 24 one-second samples of the second story movie after New Game. There were 722 changed images and zero GE downloads or full uploads in those samples. The original build of this test, `c91289c5`, ran at 36–38 FPS while idle in the crypt and about 30 at the doorway. Profiling brought the idle figure down to 33. Waiting on the GE still accounted for 8,318 of 21,352 CPU worker samples. Both the stall update and the immediate 16-bit depth read still matter.

I followed the separate `accessAddress` samples through Wasm stores to `markVramWrite`. The animated menu issued 1,685,702 writes in a 1.20-second sample. Searching backwards through sorted dirty ranges took 11,770,879 steps. The high address of a write alone did not predict locality. A typical stream was writing consecutive words below several higher, disjoint ranges.

## Change

Keep the index of the last updated CPU range as a hint. Extend it only when its end exactly matches the new start and the next range is strictly beyond the new end. Rechecking both conditions lets a flush replace or split the array. When the ranges touch, the normal merge must collapse them to preserve complete coverage queries.

Search the last eight ranges linearly, switching to a binary search on range ends for earlier writes. The same search bounds work for CPU overwrites of pending GE pixels. An insertion can still move later array elements. This changes neither VRAM aliases nor when the CPU waits on the GE. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L1355-L1361) also distinguishes a partial write from a whole framebuffer update. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Memory.java#L382-L404) retains rendering dependencies on VRAM copies.

## Verification

- A 512-interval regression made 520 lookups before the change. It now passes the ceiling of 32. A second test covers joining two runs, leaving a gap, transferring ownership and extending a range after a partial flush. An independent bitmap agreed after every 50 operations over 500,000 deterministic random writes.
- Captured 225,541 stores and 112 handoffs from a separate Chrome session. Compared all 1,258 output intervals from the 32 nonempty handoffs against the old implementation. All boundaries matched. Alternating the order across two runs of 21 timed repetitions gave median replay times of 5.780 and 5.810 ms originally, 5.210 and 5.230 ms with the bounded search alone, and 4.240 and 4.235 ms with the additional index check. Using a binary search immediately for every non-append write took 4.400 ms even with the index check.
- Repeated the comparison in Dan’s Crypt. A separate 1.62-second sample reached 389 simultaneous intervals. A ten-vblank trace contained 526,467 stores and 75 handoffs. All 2,533 intervals from 16 nonempty batches matched. Two series of 17 timed repetitions gave medians of 17.685 to 8.610 ms and 17.610 to 8.670 ms. The bounded search alone took 12.135 and 12.125 ms.
- The build, server check, 396 unit tests, 37 standalone WebGPU tests and 42 PSP graphics, movie and display cases passed. Nine memory, cache, EDRAM and transfer cases passed in each of the JavaScript, Wasm and interpreter backends. Three transfer cases also appear in the graphics set.

## Gameplay and limits

In an isolated Chrome CPU worker I alternated the old and new range trackers at the same idle camera after starting a new game. After a warm-up for each, four windows per implementation in ABBA BAAB order counted 254 display swaps in 7.479 seconds before and 264 in 7.469 seconds after, or 33.96 and 35.35 FPS. The extra instrumentation and host load can affect absolute rates. The new tracker showed 29 FPS while moving through the doorway. There was no combat in this room. The remaining GE waits keep MediEvil in the slow tier.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
