# Remove thin seams from the Angry Birds results panel

## Problem

After a three-star finish in 1-1 the yellow and green panels showed dark lines where the corners meet the stretched borders. Native rendering was clean. Turning bilinear filtering off also removed the seams at 4× but made the entire image rougher. At the higher scale WebGPU was sampling unused texels beyond the ends of the pieces.

## Investigation and change

A first test with one exactly aligned rectangle passed while the game still showed lines. The game places the right edge at 96.000015 and splits a 34-pixel corner across a 32-pixel strip and a second two-pixel strip. Treating every strip as an independent tile would stop filtering across that internal join.

The WebGPU driver now checks the same sixteenth-pixel positions used by the GE setup. For clamped direct-color textures in main memory it verifies the mapping of every vertex, allowing a one-texel axis to stretch across a border. The existing atlas shader uses the combined bounds for these pieces. Palette tiles retain independent bounds. The change only applies to the upscaled fast path with bilinear filtering, without mipmaps or indexed geometry.

## Checks and risks

A synthetic 12-pixel stretched border also exposed a native fixed-point rounding difference of 15 red units in one pixel. I used an eight-pixel span to isolate the upscale issue. Native rounding is unchanged. Before the fix the two-strip regression picked up 111 red units from outside the tile. The new test checks all four resolutions, a slightly offset mirrored tile, internal interpolation, the single-texel edge, a genuinely stretched tile and the precise reference. The build, 490 unit tests, two server checks, 57 standalone WebGPU tests and 31 PSP cases passed.

In an unmodified Chrome build at 4× I restored slot 3, advanced to 1-2 and fired another shot. A separate cold launch without a state retained three stars and unlocked 1-2 through the normal Memory Stick save. I checked the effects and ambient channels separately. Aiming in 1-2 produced 306 presents and 306 vblanks in 5.10 seconds. Moved the local disc to `perfect` based on these checks in the first two levels. Later episodes remain untested. Other games deliberately blending outside a mapped subrectangle could show different edges in fast mode.

## Screenshots

The same 1-1 results screen at 4× with bilinear filtering. The first capture was taken just before saving slot 3 and the second after a cold restore. Compare the upper left corner of each panel.

![Before, Angry Birds 1-1 results showing three stars and 32,440 points](./images/2026-12-21-angry-birds-panel-edges/before.png)

![After, Angry Birds 1-1 results showing three stars and 32,440 points](./images/2026-12-21-angry-birds-panel-edges/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
