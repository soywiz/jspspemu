# Resolve projected reduction strips before the GE copies them to RAM

## Trace

Cars Race-O-Rama uses two projected sprites per strip to downsample the scene and multiply it by itself. Each TRXKICK then targets a 128-wide image in main RAM. The VRAM-to-VRAM snapshot path cannot service that transfer. The first draw also looked like a dependency of the next one because their 512×512 source includes the scratch page. That cost about sixteen 256×258 synchronous reads per frame.

## Change and rejected shortcuts

In fast mode, `src/core/gpu/gpu_transfer.ts` reuses `ProjectedSpriteBuffer` and computes only the native pixels retained by framebuffer packing. It requires an upright, short-coordinate reduction into 16 columns of a 256-wide RGBA8888 target. It checks projection, pitch, texture filters, test and blend state, preserves stencil and leaves unsupported cases on WebGPU. TRXKICK still handles the actual copy and timing.

- Sampling the center of the guest pixel failed. At 4× the pack shader chooses the third host sample, 0.625 into the guest pixel. The two bilinear passes truncate independently with four fractional bits.
- Comparing the resulting RGB bytes with actual transfers matched seven of eight strips. The fifth used the old top row of its own destination for the last bilinear tap. Keeping both source versions during the comparison reduced the sum of absolute differences for that strip from 17 to zero. The implementation completes all samples before writing any destination rows.
- A zero-based viewport in the initial test changed the aligned endpoint. The regression uses the observed 2048 center and GE offsets, and checks multiplication, protected alpha, untouched padding, the overlapping tap and multiple rejection paths.

## Verification

- The new test initially received no fast result. Build, 462 unit cases, two player/server checks, 52 standalone WebGPU cases and 15 PSP graphics cases passed.
- At the same 4× grid the earlier run recorded 52 final blits and 834 reads of 256×258 pixels in 5.115 s. The new one recorded 78 blits and zero reads of that size in 5.102 s. Driving from slot 2 gave 83 blits in 5.109 s at 4× and 103 in 5.102 s at 1×.
- Other color and depth readbacks still limit the race. The captures are at slightly different animation times. The exact byte comparison above applies to the eight reduction transfers, not every displayed pixel or other render scales.

## Screenshots

First lap at 4×, same slot and stationary camera. The two captures are about 0.06 seconds apart on the race clock.

![Before, Cars Race-O-Rama as the first lap starts](./images/2026-12-20-cars-bilinear-reduction/before.png)

![After, Cars Race-O-Rama as the first lap starts](./images/2026-12-20-cars-bilinear-reduction/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
