# Remove the moving line in Bomberman's sky

## Reproduction

Bomberman (Europe, ULES00469) drew a thin dark line across the sky in the opening planet sequence. The later stationary map looked fine. Starting a new game from an empty file reproduced it at 4×. The line moved with the scrolling background and disappeared at 1×.

## Investigation and change

The [earlier strip correction](2026-12-20-joined-atlas-quads.md) covered multiple connected quads. This draw used a single vertical triangle strip, a T8 palette and repeat addressing. Its 480×272 screen rectangle mapped exactly to source columns 0–480 and rows 4–276 of a pitched texture. Native pixel centers stay inside, but extra bilinear samples at 4× mixed in an unrelated row.

[PPSSPP's rectangle checks](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1081-L1106) compare screen and UV spans. Jpcsp's optional coordinate doubling in VideoEngine (`00ac4d6`) would change the intended mapping here. The UVs were already correct.

In the fast WebGPU path, reuse `panelBounds` for single paletted through strips in main memory. Limit filtering to the source texel centers when the whole mapping fits. Retain interpolation inside the image. UVs crossing a texture boundary still repeat. The existing pixel-mapped sampling path keeps priority. Native and precise rendering are unchanged.

## Verification

- A new WebGPU regression in `test/gpuEdgesTest.ts` measured 63 red in the border sample before the change, where the source contained none. It now measures zero at 1× through 4×. The test checks interior interpolation, actual wraparound and the precise reference.
- In the paired 4× captures, the mean sum of RGB across image row 59 rose from 171.1 to 216.0. The adjacent rows measure 214.2 and 219.7 after the fix. The distinct dark line is gone.
- Build, 493 unit tests, 2 server checks, 58 standalone WebGPU tests and 31 targeted PSP integration tests passed.
- On the first stage, restored slot 3, moved south, and measured 153 frames and 307 vblanks in 5.114 seconds at 4×. The world map had music on channel 2. A cold start with both production workers read the 1,068-byte DATA.BIN through Continue and showed stage 1-1 in file 1. Reloaded slot 3 after restart and used Circle to place a bomb. The fuse, blast, enemies and controls worked.

## Scope

Moved this local disc to `perfect` for the tested opening, save flows and first stage. Later levels and multiplayer are untested. Other titles using out-of-rectangle filtering on purpose at higher resolutions may show different edges in fast mode. This change leaves VRAM and mipmapped textures on their existing paths.

## Screenshots

Same slot 2 at the file selection, Cross twice 1.2 seconds apart, capture about 3.05 seconds from the first press. Both use 4× in Chrome. The sky scrolls during capture. Look just above the top of the small yellow planet.

![Before, Bomberman scrolling sky at 4×](./images/2026-12-21-bomberman-scrolling-sky/before.png)

![After, Bomberman scrolling sky at 4×](./images/2026-12-21-bomberman-scrolling-sky/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
