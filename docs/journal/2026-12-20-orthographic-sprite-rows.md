# Keep orthographic post-processing sprites on the GPU

## Problem

After removing the font readback, the first Sword Art Online duel still ran at 22 FPS. A glow chain viewed small images through 512-row textures. Two of the views extended beyond the VRAM mirror when fetched in full. Only the first few rows were sampled.

## Change and investigation

A temporary Chrome experiment using the last V coordinate showed the cost of the unnecessary readbacks. Using V directly is unsafe because rounding the projected rectangle outwards can expose more source rows. Share the actual GE span alignment between the vertex batch and the projected sprite expander. Fast mode can now limit a single upright orthographic sprite with direct UVs, identity world and view matrices, top V of zero and clamped edges. Keep two rows for filtering and leave unsupported transforms on the existing path. No game ID is involved.

## Verification

- The new regression initially returned an unbounded request for a seven-row case. It covers fractional downsampling, orientation, offsets, non-finite V, perspective and Accurate mode. Build, 372/372 unit tests and 7/7 GPU cases passed, including rectangles, rotated textures and matrix mapping.
- Chrome measured 90 downloads across 60 tutorial frames (previously 172 across 43 frames). The uninstrumented counter showed 30 FPS. In the following interactive battle the skill panel showed 23 FPS. A remaining readback at 0x041cec00 and the last two rows beyond the screen need investigation.
- The reduced capture is limited to resident textures. Fallback reads still fetch the original extent. Other scenes and games can use different mappings.

## Screenshots

Same isolated Chrome profile and 2× Fast render settings, around 4.8 seconds after restoring slot 1. The prompt pulses independently. The glow on the sword and the lettering are preserved.

![Before, Sword Art Online first battle and tutorial dialogue](./images/2026-12-20-orthographic-sprite-rows/before.png)

![After, the same Sword Art Online battle and tutorial dialogue](./images/2026-12-20-orthographic-sprite-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
