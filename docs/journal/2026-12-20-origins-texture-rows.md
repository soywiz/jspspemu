# Avoid resolving adjacent VRAM surfaces for small samples of tall textures

## Problem and evidence

Silent Hill Origins (ULES00869) ran at about 22 FPS beside the truck. Tracing the five GE submissions per frame showed 45 sprites sampling a 512 × 512 texture based at 0x04170000. Their last V was 169. Reading the declared extent wrapped past the end of VRAM into other pending render targets. A separate 1:1 copy to the second half of a wide surface and a point sample at V=121 also resolved unrelated rows. Trimming the first tile alone missed the other two paths.

## Change

In fast mode, bound upward-facing clamped RGBA8888 tiles by the largest V plus two rows for filtering. Bound exact nearest copies that start at the top even on a wide destination. A single through-mode point with a constant interior UV can use the same conservative padding. Reversed tiles, out-of-range points and unsupported layouts keep the previous fallback. This change uses no disc IDs.

## Checks and limits

- Added a regression to `test/gpuTest.ts`. Before the change the tile case gave an unknown extent instead of 171. The test also checks accurate mode, wrapping, reversed tiles, multiple points and wide copies.
- Build, 437 unit tests, server checks, 50 standalone WebGPU cases and 11 PSP graphics tests passed.
- In the same Chrome worker at 2×, 111 frames over 5.1 s initially triggered 111 reads at 512 × 320, 333 at 512 × 544, 111 at 480 × 272 and five smaller reads. With the new methods the next 112 frames over 5.1 s needed only 111 reads at 512 × 544. There was no significant speed change. A one-byte request at 0x04000780 still triggers a full download.
- PPSSPP's [self-texturing settings](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2491-L2501) make flashlight and moving shadows worth checking separately. The static view does not establish their correctness.

## Screenshots

Chrome at 2× beside the truck, without moving the player. The fog animation continues between captures.

![Before, Silent Hill Origins in the fog beside the truck](./images/2026-12-20-origins-texture-rows/before.png)

![After, Silent Hill Origins in the fog beside the truck](./images/2026-12-20-origins-texture-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
