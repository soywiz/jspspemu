# Reduce small bilinear exposure tiles on the GE worker

## Problem

After [retaining the LCD](2026-12-23-cars-scanout.md), Cars Race-O-Rama still waited for two GPU downloads per frame just to calculate exposure. It folds sixteen tiles of a 128 × 128 RAM image onto one 16 × 16 square. A through sprite modulates the result into a different 8 × 8 region of the same pitch. TRXKICK reads the result to set the scene brightness, [also documented by PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/assets/compat.ini#L2368-L2384).

## Investigation and change

- Recorded both intermediate images in the Chrome GE worker. Sampling at pixel center gave 26 differing red, 37 green and 3 blue bytes in one 8 × 8 result. Using the retained host sample at 4× gives a bilinear weight of 12/16 in each axis. That matched every RGB byte of both stages across three samples each.
- The [transfer implementation](../../src/core/gpu/gpu_transfer.ts) validates the whole primitive before modifying VRAM. It applies the two truncations, modulation and source alpha in draw order and leaves the stencil bytes alone. It uses disjoint regions, exact 2:1 footprints and fixed zero or one destination factors. Other states use the normal renderer. The [GE loop](../../src/core/gpu/gpu_core.ts) orders earlier draws before the reduction and advances the continuation and vertex cursor for the full batch.
- The initial fast version presented zero frames on WebGPU. The CPU writes remained dirty in the LCD padding. [Memory](../../src/core/memory.ts) can now check visible columns without consuming those ranges. A one-byte spill to the next row still requires the regular display path.

## Verification and limits

- [GPU cases](../../test/gpuTest.ts) failed on the missing tile operation and then on the dirty padding. All 205 GPU unit cases now pass. The build, 627 unit tests, 11 server checks, 84 standalone WebGPU cases and 15 PSP graphics autotests passed.
- Same 4× slot 2 grid, Cross held for 5.5 seconds, JavaScript dynarec and both workers. The prior 110 presentations in 6.046 seconds rose to 124 in 6.055 seconds, 20.5 FPS, all on WebGPU. Neither 256 × 34 nor 256 × 20 appeared in the readback trace. Three larger reads per frame still constrain driving speed.
- Native pixels are sufficient for this reduction and transfer. Reading the same scratch space later as a scaled render target may yield different subpixel detail. The byte comparison covers the measured 4× exposure passes.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
