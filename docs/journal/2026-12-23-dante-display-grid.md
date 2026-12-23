# Preserve render resolution through a grid of LCD sprites

## Problem

The Chrome display was 1920 × 1088 at 4× but Dante's Inferno looked like a 480 × 272 game enlarged with nearest sampling. In combat, the GE rendered a scaled RGBA8888 scene at `0x04088000` and copied it to the RGB565 display at `0x04000000`. The draw used eight 120 × 136 rectangles, white modulation and a 512 × 512 texture extending into a second page. The existing [single-row copy](./2026-12-21-phantasy-star-2-display-copy.md) rejected all three properties. Each frame sampled the native snapshot.

## Change

The [driver](../../src/core/gpu/webgpu/driver.ts) recognizes contiguous rows covering exactly 480 or 512 by 272 pixels, with identical UV and XY endpoints. Unblended white modulation into RGB565 is eligible because the destination discards alpha. The [framebuffer](../../src/core/gpu/webgpu/framebuffer.ts) permits extra rows below the LCD if the first 272 rows still belong to the same intact, unconverted snapshot. Precise mode, filtering, partial draws, stale snapshots and feedback keep the existing paths. No disc ID is involved.

## Verification

- The new [WebGPU case](../../test/gpuEdgesTest.ts) read green instead of red at the first subpixel on the old implementation. The fixed build preserves both colors, then uses the native snapshot after a CPU write. All 78 standalone WebGPU tests, 607 unit tests, 11 server checks and the web build passed.
- The first capture at a fixed delay after restore showed the same native saved image on both builds. To compare fresh frames, captured the 40th display copy from slot 1 after the introductory movie, with no input, in Chrome with JS dynarec, both workers, 4× and xBRZ. The earlier worker was rebuilt from `f59d2669`. Enemy and fire animation may vary slightly.
- Counting horizontal green-channel steps over 18 by column modulo four gave [31481, 0, 0, 0] before and [7855, 6455, 5622, 6513] after. The final texture binding now reports 4×. The HUD still depends on the original art. Combat speed is a separate issue.

## Screenshots

Compare the fighters, the wooden beams and the rim of the brazier.

![Before, native resolve in the first fight](./images/2026-12-23-dante-display-grid/before.png)

![After, 4× display copy in the first fight](./images/2026-12-23-dante-display-grid/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
