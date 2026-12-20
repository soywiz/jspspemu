# Read an isolated RGBA8888 channel without downloading a framebuffer

## Observation

Silent Hill Origins (ULES00869) requests one byte at 0x04000780 once per frame on the first playable street. It is the red channel at (480, 0). One later render target already owns rows within the old snapshot. Requiring a completely untouched snapshot, as the depth probe does, would miss this case.

## Change

- The existing readback shader can select one source row. Rasterize one pixel in its color plane for RGB or in the stencil plane for alpha. A snapshot with no stencil uses the bulk path's opaque alpha.
- Only a 32-bit color target offers a byte probe. Translate the physical address with its actual stride and first captured row. Existing memory checks exclude gaps and overwritten bytes.
- Merge this byte into the ranges that must be preserved during a future download. Only the first distinct byte per pending write uses the probe. Larger reads and subsequent different addresses keep the bulk path to avoid one synchronization per byte.

## Checks and residual risk

The regression in `test/gpuTest.ts` failed with 42 instead of 1 before the fix. It checks all four lanes on a nonzero first row, a newer overlapping write and a CPU change to the original byte. Build, all 438 unit tests, server checks, 50 standalone GPU cases and 11 PSP graphics tests passed.

A clean Chrome start at 2× reached the same street. Previously 112 frames in 5.103 s needed 111 reads at 512 × 544. Afterwards 110 frames in 5.100 s needed 110 reads at 1 × 1 and no bulk reads. The smaller transfer still waits for the GPU. This is a bandwidth improvement with no measurable frame-rate gain here. A three-second sample found the GE worker idle in 1716 of 2377 samples. The CPU worker was busy with vector arithmetic and register reads. Cinematics make other, larger requests and are outside this result.

## Screenshots

Both captures show the first street at 2×. The second follows a cold boot, with the fog in a different phase.

![Before, Silent Hill Origins beside the truck after the cutscene](./images/2026-12-20-origins-color-probe/before.png)

![After, Silent Hill Origins beside the truck after the cutscene](./images/2026-12-20-origins-color-probe/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
