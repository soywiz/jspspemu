# Avoid reading unsampled framebuffer rows during post-processing

## Problem

After [retaining the 14×14 transfer](./2026-12-20-burnout-resident-transfer.md), Burnout Dominator still downloaded that area every other frame. A 512-row addressable RGBA8888 texture at `0x04088000` includes the temporary copy at `0x04170000`. Filling the gap between GPU surfaces forced a read even though the game sampled only the top of the texture.

## Investigation and change

A temporary 280-row limit in the paused scene reduced 124 readbacks in 83 frames to 115 in 115 frames. A fixed cutoff would lose valid pixels from taller draws. The trace showed through-mode sprites ending at fractional V coordinates and joined strips mapping the first 272 source rows onto targets of different heights. As with the [effect targets](./2026-12-20-burnout-effect-rows.md), distinguish the sampled region from the allocated surface.

For fast rendering, bound the capture using the indexed float coordinates. Reserve two rows for filtering and keep the existing last-row capture for repeat. Require consistent top and bottom edges across joined strips. Fall back for negative or nonfinite V, conflicting edges, large batches, morphing and skinning. The first implementation intercepted projected sprites and broke the existing seven-row orthographic glow test. Limiting the new code to through mode restored the projected path.

Cold boot exposed another missed case. The real texture has a declared height of 1,024 and a sampled height of 512. The 512-row test passed but the game still made 225 downloads in 150 frames. The extended test reproduced the missing 274-row bound. Through V is already in texels. The shader divides by the declared height and multiplies by the same height before looking up the stored pixels. Use the actual V span in both cases.

## Verification and limits

- The new regression reported no bound instead of 59 rows before the change. It checks fractional sprite coordinates, degenerate strip joins, repeat and clamp, mismatched spans, invalid coordinates and the precise fallback.
- Build, 417 unit tests, isolated-server test, 48 standalone WebGPU tests and 31 targeted PSP cases passed.
- Chrome, fast mode, both workers at 2×. The first challenge ran at 419 frames in 14.04 seconds on the opening stretch. The car passed the bend on that run. After restarting, braking at the chevrons let us measure the same flare with and without the last change. Replacing just the row calculation in the live worker with the newly built method reduced 225 downloads in 150 paused frames to 239 in 239. The PNG files compare byte for byte. After resuming, the game presented 240 frames in 8.01 seconds with 240 downloads.
- The remaining two-row palette still synchronizes with RAM. The first event is playable. Later events, sustained audio and other lighting conditions still need review.

## Screenshots

The first World Tour event at 2×, paused after braking on the right shoulder at the left turn. The flare, shadows, rear of the Classic Muscle and road signs stay unchanged. Compare the readback counts above.

![Before, Burnout Dominator paused at the sunlit chevrons in the first challenge](./images/2026-12-20-burnout-float-texture-rows/before.png)

![After, Burnout Dominator paused at the sunlit chevrons in the first challenge](./images/2026-12-20-burnout-float-texture-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
