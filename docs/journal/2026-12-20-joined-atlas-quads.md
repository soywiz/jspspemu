# Bound filtering to individual tiles in joined 2D strips

## Reproduction and diagnosis

Bomberman (Europe) displayed a pale horizontal line partway across the Spanish load panel. Small dashes also appeared above some letters. The level itself looked fine. The line disappeared at 1×. The narrow lettering was a separate question. A capture of GE vertices showed that the game deliberately squeezes 16×16 texels into a 9×16 box during its stick check.

The load panel used a 512×256 paletted texture and 688 indices in one through-mode strip batch. The font had a separate 586-index batch. Both contained independent four-vertex strips with degenerate connectors. The earlier single-quad and sprite corrections never ran on these batches. Additional host samples near an edge could blend with the next row in the atlas. Changing the system font would have missed the source entirely.

## Change

In Fast mode above 1×, check the exact connector and index sequence before allowing the vertex shader to read each group of four vertices. For a rectangle with integral in-range texture bounds, limit bilinear sampling to its first and last texel centers. Both orientations and mirrored tiles work in a single draw. Leave other triangles, repeated coordinates outside the texture, mipmaps, native resolution and Accurate mode alone. There is no disc ID check.

[PPSSPP's rectangle logic](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/SoftwareTransformCommon.cpp#L1081-L1106) compares screen and texture spans to identify pixel mapping. Here the frame already uses stretched geometry and a single draw mixes different rectangles. The fix retains interpolation inside each cell. Jpcsp's VideoEngine at 00ac4d6 includes a 2D texture coordinate doubling setting. These GE coordinates already select the correct tile.

## Verification and limitations

- The new WebGPU regression in `test/gpuEdgesTest.ts` first returned 28049 instead of 65280 on a solid green tile beside red. It now covers 2×, 3×, 4×, mirrored coordinates, repeat and Accurate filtering. All 35 standalone WebGPU tests passed.
- Build, 374 unit cases, the server check and seven PSP cases passed (rectangles, linear and nearest filtering, size, rotation, exact texture and UVs).
- In isolated Chrome, started with no data, played level 1-1, placed bombs, saved via the game's menu, rebooted from disc and loaded the first file. The corrected build also read the save and entered the level at 30 FPS. Moved this disc to ingame. Later levels, multiplayer and a full audio comparison remain unchecked.
- A title deliberately blending across adjacent paletted tiles at integer endpoints could look different when upscaled. The classifier leaves nonrectangular UVs alone.

## Screenshots

Same Spanish load prompt at 2× in Fast mode. Look below the upper border on the right and above the bottom line of text. The gold background scrolls between captures.

![Before, Bomberman Memory Stick load panel](./images/2026-12-20-joined-atlas-quads/before.png)

![After, Bomberman Memory Stick load panel](./images/2026-12-20-joined-atlas-quads/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
