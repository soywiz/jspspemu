# Upscale installed game artwork in the launcher

## Problem

The launcher showed ICON0, PIC1 and PIC0 with ordinary browser image scaling. The in-game texture preference only affected GE draws. In Puyo Pop Fever the original PIC0 also overlapped the URL action, and a portrait screen showed the hard edges of the letterboxed background.

## Change

Add a separate, localized Settings choice for Anime4K (default), xBRZ or Original. Use the existing xBRZ compute shader with a premultiplied output variant that omits its GE-only strip of native texels. Port [Anime4K v3.2 Upscale CNN x2 S](https://github.com/bloc97/Anime4K/blob/7684e9586f8dcc738af08a1cdceb024cc184f426/glsl/Upscale/Anime4K_Upscale_CNN_x2_S.glsl) to WGSL and ship its MIT license. Four convolutions produce a correction for each pixel in a 2×2 block. Preserve PNG coverage and apply the correction inside that coverage. Run the network twice for 4×.

After the selection settles, keep the original PNG visible until the chosen filter finishes. Cache one set of stills for the last selected row. When leaving a row, restore its original icon, cancel late results and let ICON1.PMF keep its existing animation path. Put the background behind PIC0 regardless of decode order. Move PIC0 clear of the main actions and apply the portrait fade to the artwork bounds.

## Verification

- The new launcher markup check failed on the previous build. The build, 551 unit tests, six server tests and 42 WebGPU edge tests passed after the change.
- Chrome passed the launcher, language and presentation checks. The new browser test checks persisted selections, independent gameplay settings, distinct edge pixels, opaque color, transparency, cancellation and cache reuse. It also passed with WebGPU hidden.
- A keyboard change from Anime4K to xBRZ replaced all three layers. The selected Puyo Pop Fever background grew from 480 × 272 to 1920 × 1088, PIC0 from 310 × 180 to 1240 × 720, and ICON0 from 144 × 80 to 288 × 160. Original retained all three native dimensions. Checked portrait at 390 × 844.
- Liberty City Stories played its animated icon over the scaled still and removed both canvases on tab change. Cave Story kept its PNG artwork with WebGPU unavailable.

## Limits

Only the selected game's stills are enhanced. The launcher retains browser scaling on failure, on devices without WebGPU and for the Original option. Larger inputs are capped at 2× to bound working memory. Chrome on this Mac reports an extra canvas copy for RGBA output on a BGRA display. This runs on preview generation, outside the game's frame loop.

## Screenshots

Puyo Pop Fever selected in Chrome at 1440 × 816 with reduced motion. The first pair compares the earlier launcher to Anime4K. The clock reflects capture time.

![Before, Puyo Pop Fever menu with static artwork](./images/2026-12-21-launcher-art-filters/before.png)

![After, Puyo Pop Fever menu with static artwork](./images/2026-12-21-launcher-art-filters/after.png)

The same view with the new layout held fixed, switching from Original to xBRZ. Compare the curves in the logo and the lettering on the right.

![Before, Puyo Pop Fever menu with the PIC0 overlay on the right](./images/2026-12-21-launcher-art-filters/xbrz-before.png)

![After, Puyo Pop Fever menu with the PIC0 overlay on the right](./images/2026-12-21-launcher-art-filters/xbrz-after.png)

## Prompts

> las imágenes de fondo/iconos de los juegos están escalados con xBR? solo bicúbico? anime4k?

> le podemos pasar un anime4k?

> que podamos elegir en settings si anime4k o xBRZ

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
