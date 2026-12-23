# Limit texture capture for tiled GE patch reductions

## Problem

Juiced 2 downsamples a 480 × 272 scene with a tiled, through-mode patch. The source texture describes a 512 × 512 view of a color page. The emitted triangles sample the top 272 rows, yet the capture also read the bottom of the view where an unrelated RGB565 effect had pending GPU writes. The resulting readback appeared inside the race profile.

## Change

Use the tessellated vertex format when creating a patch batch so texture capture can interpret its actual geometry. Restore the control-point format before queueing the batch. The scaled Fast path now recognizes float triangle lists with the same top and bottom positions and texture rows across the tiles. It captures the sampled rows plus the existing filter margin.

The initial triangle-list regression passed in isolation and made no difference in the game. A worker trace showed that batch capture still saw the original 16-bit control-point format. Adding a real GE patch regression exposed that missing step. An earlier trial expanding the offscreen effect's restore scissor reduced small uploads and still performed synchronous downloads, so it was left out of this change.

## Verification

- The triangle-list regression and the GE patch regression both returned an unbounded texture capture before the corresponding changes. They now request 274 rows for a 272-row reduction from a 512-row texture. The patch test also confirms that VTYPE retains its original control-point format after the draw.
- The production build, 662 unit tests, 12 player checks, 58 WebGPU edge checks, and nine selected PSP integration cases passed. The PSP cases included Bézier and spline rendering, texture size and rotation, filtering, and render-target copies.
- Replayed slot 4 in the first HIN race at 4× in isolated Chrome. Two alternating samples with the crop disabled averaged 11.8 presented FPS and 121 synchronous canvas reads per sample. With it enabled, they averaged 12.7 FPS and 103 reads. The remaining reads include progressive uploads to the RGB565 effect targets. The game remains classified as slow.
- Captures at the same vblank from slot 4 were byte-identical with and without the crop.

## Execution metadata

- Date — 2026-12-24
- Provider — OpenAI
- Model — gpt-6.2-sol
