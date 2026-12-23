# Keep the scaled display when effects draw into the row padding

## Problem

Cars Race-O-Rama (ULES01333) selected a 4× render target but presented every racing frame through the native 480 × 272 canvas. The 16-bit display begins at `0x04088000` and the scratch surface at `0x040883C0`. Both have a 1,024-byte pitch. The final 64 bytes on each line are outside the 480 visible pixels. The two surfaces overlap if treated as linear intervals.

## Investigation and change

[PPSSPP documents the exposure read and depth palette passes](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/assets/compat.ini#L2368-L2384). [Jpcsp processes the transfer sequence in its GE loop](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3445). These operations still have to reach guest memory.

The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) retains the LCD image when the CPU dirty rectangle or GE write fits entirely in the padding of every row with the same byte pitch. A spill, unknown width or different pitch still invalidates it. The [driver](../../src/core/gpu/webgpu/driver.ts) bounds projected sprite batches using every snapped diagonal. That alone left an 8 × 8 through sprite reporting a 1,024-byte write. Bounding that sprite reduced the reported width to 32 bytes. The two scratch downloads changed from 256 × 544 each to 256 × 34 and 256 × 20.

## Verification and limits

- Two [unit regressions](../../test/gpuTest.ts) failed first on invalidation and a 1,920-pixel bounding width. Both now pass, including the wider final sprite, malformed coordinates and visible overlap.
- Build, 84 standalone WebGPU tests, 626 unit tests, 11 server checks and 15 PSP graphics cases passed.
- Chrome, JavaScript dynarec, both workers, 4×, slot 2 on the starting grid. Held Cross for 5.5 seconds in each six-second replay. The baseline presented 104 frames in 6.024 s, zero via WebGPU. The change presented all 110 frames via WebGPU in 6.046 s, about 18.2 FPS. The game used two vblanks per frame. The race remains slow. An upscaled final surface does not guarantee that earlier effects retained subpixel detail.

## Screenshots

Both captures show the stationary start at 0:00.33. The second image was reduced to LCD size for comparison. Look at the narrow letter edges and the gauge numerals.

![Before, native canvas after the scratch pass](images/2026-12-23-cars-scanout/before.png)

![After, the GPU display survives the scratch pass](images/2026-12-23-cars-scanout/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
