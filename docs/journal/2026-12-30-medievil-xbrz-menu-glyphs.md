# Apply xBRZ to paletted 2D triangle fans in MediEvil

## Problem

The pause menu blits each letter and its shadow as a four-vertex through-mode triangle fan drawn from a 512 × 256 palette atlas. The same menu uses sprites for the hands. In a WebKit capture with xBRZ selected, the 4,980 font draws over 30 vblanks sampled the original nearest-filtered atlas while the sprite draws received reconstructed textures. Omitting the atlas in an isolated diagnostic confirmed that it supplies the letters alone.

## Change

Recognize rectangular fans that map the positions and UVs one-to-one. Normalize both perimeter orders to the corner order used by the existing textured strip check. For source-alpha blended fans with clamped palette textures, pass the precise tile bounds to the existing xBRZ texture sampler. Its bounded interpolation handles the edges where reconstruction could pick up a neighboring letter. The existing alpha test and blend continue to consume the sampled color and coverage.

The new fan route applies when xBRZ is selected and the render scale exceeds 1×. It uses the existing reconstructed texture cache. Nonrectangular geometry, wrapped UVs, stencil tests and color tests stay on their original route. The initial prototype reused the strip validation for a fan with its vertices normalized. The source change adds checks for degenerate and invalid indices and restricts use to standard source-alpha blending.

## Verification

- In WebKit, all 4,980 font draws used xBRZ at the selected 2× and 4× scales. Chrome at 4× produced the same selection after 120 guest vblanks of warmup so Start was sampled. Both engines reported zero JavaScript dynarec compilations and zero Wasm failures.
- With xBRZ disabled, WebKit again recorded a reconstruction factor of zero for every glyph. At 4× with xBRZ enabled, all screenshot differences above the two-percent luminance threshold fell within the text bounds.
- Two timed 240-vblank pauses at 4× in headless WebKit gave 59.92 FPS in both control runs and 59.94 and 59.93 FPS with the change. The worst frame intervals across the warmed samples were 25.16 ms for the control and 21.84 ms for the change. The comparison measures the stationary pause menu and does not establish performance during camera movement.
- The web build passed. The 1,580 unit tests and 14 local server tests passed. Six Wasm PSP graphics cases covered triangle fans, strips, palette offsets, nearest 2D filtering, blending and depth precision. The new unit case covers both fan winding orders, a strip, mirrored UVs, a degenerate fan, invalid indices and wrapped sampling.

## Screenshots

Headless WebKit, Dan’s Crypt pause menu, 4× WebGPU, DPR 2 and xBRZ textures. Restored the same state and opened the menu with Start. Captured both images 240 guest vblanks after the initial menu sample.

![MediEvil pause menu with pixelated lettering before the fan reconstruction](./images/2026-12-30-medievil-xbrz-menu-glyphs/before.png)

![MediEvil pause menu with reconstructed lettering while the hands and background retain their appearance](./images/2026-12-30-medievil-xbrz-menu-glyphs/after.png)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
