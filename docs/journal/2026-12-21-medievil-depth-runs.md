# Read small depth surfaces once on consecutive CPU samples

## Problem

The [one-pixel probe](./2026-12-20-killzone-depth-probe.md) helps with isolated depth reads on full-size targets. In Dan’s Crypt the CPU reads a 16 × 16 square from a 64 × 64 target through mirror 3. In 30 vblanks it read 7,680 halfwords. The first call at `0x0415a040` waited for a one-pixel WebGPU read. The next sample from the same snapshot triggered another wait for a 64 × 128 packed color, stencil and depth download. An intervening draw could even replace the snapshot between adjacent samples.

## Change and checks

In `src/core/gpu/webgpu/readback.ts` skip the separate GPU depth probe for captures limited to 64 columns and the first 64 rows of both planes. The first actual read resolves the small snapshot. This bounds the read at 32 KiB and the pitched CPU array at 256 KiB. Untouched surfaces remain on the GPU. An intact [clear rectangle](./2026-12-21-killzone-depth-clear.md) can still answer directly. [PPSSPP’s depth readback](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/DepthBufferCommon.cpp#L167-L247) also supports reading a rectangle with a separate destination stride.

- The new regression first recorded both a 1 × 1 and a 64 × 128 read. It now checks one read, correct values across bank boundaries and the last sample. The existing full-size test still checks an isolated read, CPU write and bulk fallback. Build, 474 unit tests, two player checks, 54 standalone WebGPU tests and 31 PSP cases passed.
- In an isolated Chrome session at 4×, four 3.1 s intervals in old, new, new, old order produced 109, 111, 110 and 109 frames. The original intervals together made 175 single-pixel and 109 bulk reads. The new intervals made 128 bulk reads only. Total measured time inside the canvas read path went from 1,360 to 1,327 ms. This reduces redundant transfers. The timing difference is small.
- An early test-only timing probe wrapped one syscall twice under two import numbers. A save in the test profile worked in memory but the serializer rejected the remaining callback. Discarded that run, restored the pre-existing movie state in slot 3 and repeated without the probe. Slot 4 then persisted across a cold start.

## Gameplay and limits

Ran through the first doorway holding the analog stick forward. Before the change the worker made 74 one-pixel reads and 69 bulk reads in 5.10 s. After reloading the new save following a page restart it made 73 bulk reads and zero isolated ones in 5.10 s. These two runs used different saves at the same starting position. Both reached about 27 FPS, so MediEvil remains in the slow tier. A single isolated sample from a small target now copies more data. Large targets keep their separate probe.

## Screenshots

Chrome, 4×, moving into the next room after loading the crypt. The character is at a slightly different position in the two runs.

![Before, MediEvil running through the first doorway at 4×](./images/2026-12-21-medievil-depth-runs/before.png)

![After, MediEvil running through the first doorway at 4×](./images/2026-12-21-medievil-depth-runs/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
