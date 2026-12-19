# Keep shared edges continuous across WebGPU draw paths

## Problem

A square split one GE subpixel past the diagonal pixel centers had 32 missing samples at 2×. A large batched mesh received a 1/16-pixel bias while the small adjoining draw expanded its triangle and applied GE coverage in the fragment shader. The sprite adjustment did not apply to either triangle.

## Change

Fast mode removes the batch-dependent position bias for triangles. Above native resolution, WebGPU owns coverage on both sides of the edge. The GE texture planes still determine UVs and LOD. Accurate mode keeps its previous coverage path.

## Verification

- A new WebGPU readback test first failed with 32 holes. The test now counts zero holes and zero pixels outside the square at 1× through 4×. The sprite test also passed.
- The build, 293 unit tests, server test and eight PSP triangle, line and clipping cases passed. The ninth case, `gpu/primitives/points`, differed at four pixels starting at (14, 20). The pre-worker test log had the same failure. Both transformed 16-bit points appeared one pixel up and left.
- Played a solo battle in Bomberman Land with three CPU opponents through the result screen. The 27-second window including the result averaged 59.95 FPS. Moved the game from no-boot to ingame.
- The edge fixture exercises textured through triangles. Subpixel rounding after 3D projection and line endpoints need separate checks.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
