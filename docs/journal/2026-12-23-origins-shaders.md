# Specialize textured meshes and through sprites in the burning house

## Problem

After [removing the display readback](2026-12-23-origins-filter-rows.md), Silent Hill Origins still ran at 46–48 FPS beside the upstairs flames. In one frame, more than 120 blended projected mesh draws and several screen-sized sprite passes still used the entire GE shader. The previous mesh mask only told WebGPU which effects could be absent.

## Investigation

- Deferring stencil backups until a color switch halved the number of copies but produced just 168 frames in 3.50 seconds. Replacing repeat division with a power-of-two mask produced 134 frames in three seconds versus 134–137 on the original shader. Neither experiment was kept.
- Excluding unused features helped less than also telling the compiler which flags must be set. In a warm comparison at slot 2, the original presented 166 frames in 3.60 seconds. Specializing just the textured meshes gave 189. Combining meshes and through sprites gave 208 in each of two runs. Splitting out more variants increased compilation work for little extra gain.

## Change

The [pipeline selector](../../src/core/gpu/webgpu/commands.ts) verifies the required and allowed flags for each family and includes its identity in both pipeline cache keys. The [WGSL shader](../../src/core/gpu/webgpu/shaders.ts) fixes the guaranteed bits in both stages. Ordinary and projected textured triangles share one variant. Textured through sprites with a UV plane share another. Unsupported effects and precise mode keep the full shader. No title-specific setting or reduction in render scale is needed.

## Verification and limits

- The [pipeline test](../../test/gpuTest.ts) failed on the missing required mask and now checks both cache keys, variant reuse and rejection of unsupported effects. Three [WebGPU comparisons](../../test/gpuEdgesTest.ts) matched the full shader across all 18,432 RGB samples each at 4× with xBRZ, covering direct UVs, projected UVs and a stretched sprite.
- Build, 624 unit cases, 11 server checks, 84 standalone WebGPU cases and 15 targeted PSP graphics cases passed.
- Chrome, JavaScript dynarec, CPU and GE workers, 4× and xBRZ. A fresh load of slot 2 gave 470 presentations in 8.043 seconds (58.4 FPS, 97.6% guest speed). Running left, right, forward and back in the fire gave 541 in 9.025 seconds (59.9 FPS, 100% speed). Moved the European disc to `ingame`, reopened it and verified slot 2 again. The subsequent view ran at 60 FPS over ten seconds.
- New shader variants may cost time on first use. These samples cover the opening house and do not establish sustained full speed in the rest of the game.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
