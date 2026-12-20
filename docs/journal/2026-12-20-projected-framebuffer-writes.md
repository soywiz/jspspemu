# Track only the rows covered by a projected sprite

## Problem

After advancing the Sword Art Online tutorial, the battle palette ran at 23–25 FPS. Several 4–68 row effects used a 272-row scissor. The renderer marked all 272 rows as changed. Reading a subsequent palette or UI texture then downloaded an unrelated render target.

## Change and investigation

Use the expanded rectangle's snapped diagonal and viewport to bound the pending color write, with one host pixel of padding for rounding. This applies to single projected rectangles in Fast mode. All other draws keep their existing bounds.

Clipping the scissor itself looked attractive but fell to 20 FPS and caused 204 downloads in 37 frames. A later offset copy needed two extra rows of the same target after a render pass had begun. At that point the renderer had to upload the additional rows from RAM. Keeping the original scissor for restoration and narrowing only the write record allows the renderer to prepare the whole region with GPU copies.

## Verification

- The regression initially reported 544 host rows for a 137-row bound. It covers larger vertex strides, inverted spans, empty intersections, non-finite coordinates and multiple rectangles.
- Build, 373/373 unit tests and 34/34 standalone WebGPU tests passed, including projected glyphs and framebuffer restoration.
- Chrome measured 30 downloads over 60 frames after the change, down from 64 over 43. The uninstrumented counter sampled 25–30 FPS over eight seconds. An extra two rows from the main framebuffer still require a depth read every other frame.

## Screenshots

Same Chrome profile, 2× Fast rendering and battle palette, 4.8 seconds after restoring slot 2. The enemy's idle pose varies. The panel, background and ability text should remain unchanged.

![Before, Sword Art Online first battle and tutorial dialogue](./images/2026-12-20-projected-framebuffer-writes/before.png)

![After, the same Sword Art Online battle and tutorial dialogue](./images/2026-12-20-projected-framebuffer-writes/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
