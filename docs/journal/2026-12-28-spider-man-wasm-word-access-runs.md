# Share RAM bounds checks across consecutive Wasm word accesses

## Change

The linked Wasm CPU backend checked the physical RAM bounds separately for each word load or store. The emitter now shares a check across runs of three to eight consecutive word accesses that use the same base register and alignment. The check covers the lowest and highest displacements. Each access still executes in guest order, with raw integer bits for FPU loads and stores. A load that replaces the base register ends the run. Outside the guarded range, each access uses the normal bus helpers with its full guest address. The instruction budget and the treatment of branch delay slots are unchanged.

## Verification

- The regression case crosses the upper RAM boundary through an uncached alias with unaligned guest addresses. It checks that all three operations go through the bus in order, preserves the NaN payload stored by `swc1`, and checks that the next instruction uses the newly loaded base register. The same test also checks the direct path and the exact instruction charge. The unmodified emitter failed the bus-order assertion as expected.
- The prototype alternated the current emitter with a minimum run length of two or three in the same 4× Chromium replay from the Spider-Man 3 combat snapshot. Both thresholds preserved the 378 GE enqueues, 156 presentations including lead-in, and matching end images in all 12 windows. Grouping pairs left the warm median near 2,588 ms. Grouping at least three reduced it from 2,587 to 2,507 ms, so the emitter uses that threshold.
- A preliminary replay of the final code compared against the earlier release, which also differed in ThreadMan. Three of its 16 windows diverged in enqueue count, presentation count, or final image. The controlled replay then built both variants from the same revision, changing only the emitter. All 16 windows matched the expected enqueue count, presentation count, and end image. Four first-load windows per variant put the median at 2,820 ms before and 2,778 ms after. Four second-load windows put it at 2,565 ms and 2,520 ms, a 1.7% reduction. The game still runs below its original speed in this scene. The result measures this combat segment with xBRZ at 4× on this Mac.
- The build passed. The full unit suite passed with 1,043 unit cases and 12 isolated-server cases. Nine selected CPU, cache, FPU, VFPU, GE, and GPU transfer fixtures passed on each of the JavaScript, interpreted, and experimental Wasm backends.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
