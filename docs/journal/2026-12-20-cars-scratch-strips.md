# Avoid a framebuffer resolve for each narrow VRAM scratch strip

## Problem

Cars Race-O-Rama entered the first race at about 1–2 FPS at 4×. The GE alternates between 16-bit and 32-bit views of the last 64 bytes of each 1024-byte row. Each of 30 strips expands a paletted depth sample into a pair of 565 values, replaces just the RGB portion of each 8888 pixel, then copies the packed result back as 565. Resolving each format change as a whole surface caused 266 reads of 512×272 pixels alone in 5.12 seconds.

## Change and evidence

- PPSSPP `cde820ca` documents the depth expansion and the separate 8×8 exposure read in `assets/compat.ini`. Jpcsp `00ac4d6d` keeps stencil in the high byte in `RendererTemplate.java`. Dropping all readbacks would also drop exposure data. A straight RGB copy would lose fog.
- In the fast renderer, `src/core/gpu/gpu_transfer.ts` copies matching through-mode sprites in VRAM at native pitch. It resolves banked depth in aligned 32-byte runs, uses the loaded CLUT and preserves stencil. Only the written columns become dirty. The GE retains its vertex cursor and continuation state.
- The path requires no outstanding drawing, nonoverlapping ranges, nearest replacement, the observed pitches and sizes, and no active tests, partial RGB mask or blending. Other cases still use the renderer. There is no disc ID check.

## Verification

- The GE list regression in `test/gpuTest.ts` originally submitted three draws. It now submits zero and checks first and last rows, neighboring bytes, VADDR, and four ordinary-rendering fallbacks.
- Build, 460 unit tests, both player/server checks, 51 standalone WebGPU tests and 15 PSP graphics tests passed.
- Chrome, default 4×, slot 2. The 512×272 reads fell to zero. A 5.127 s replay completed 37 final screen copies (7.2 FPS), with the panel also showing 8–9 FPS in earlier runs. This counts the guest final blit because the software display path is also used. The 310×280 region around the car matched exactly across the captures.

## Remaining risk

The native-pixel conversion can lose subpixel detail. The scene still spends time on stencil-dependent blending and the separate luminance reduction. This is a partial speed improvement, not a full-speed result.

## Screenshots

Same parked car on the first lap, slot 2 at 4×. The race timer differs by about 0.1 seconds.

![Before, Cars Race-O-Rama on the starting straight at Radiator Springs](./images/2026-12-20-cars-scratch-strips/before.png)

![After, Cars Race-O-Rama on the starting straight at Radiator Springs](./images/2026-12-20-cars-scratch-strips/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> Va super lwnto?

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
