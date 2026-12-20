# Keep projected glyphs aligned on tall render targets

## Problem

The lower-case letters on LittleBigPlanet's Spanish information screen lost their top rows. The last line and the instruction to press Cross made this especially visible.

## Investigation and change

The same defect appeared at 1× and 2× with texture scaling off. The glyphs used projected sprites and the same intact paletted font in all four batches. The endpoint coordinates were correct in the CPU expander, including the row rounding used by PPSSPP's software rasterizer in `DrawRectangle`. Changing sprite rounding would also have affected their coverage.

An earlier background draw requested 274 rows. The vertex shader transformed positions to clip coordinates using the enlarged attachment, then converted them back to texture interpolation origins assuming 272 rows. Lower rows could be off by two texels. The shader now derives the height from the actual attachment and the rendering ratio, including when a later batch returns to the LCD region.

## Verification

Replayed the same GE submission 173 after selecting Español, with texture scaling off at 960×544. Compare “No extraigas” and “Pulsa” at the bottom.

![Clipped letters in the Memory Stick warning and Cross instruction](images/2026-12-20-projected-glyphs/before.png)

![Complete letters on the same warning after using the attachment height](images/2026-12-20-projected-glyphs/after.png)

Also checked 1× replay and Chrome with the player. A regression draws a green glyph surrounded by red on a 274-row target then a 272-row region. The old shader sampled red. All 18 WebGPU edge tests, 362 unit tests, server test and build passed. Rotated sprites and other unusually sized targets remain additional coverage candidates. The subsequent installation error is separate.

## Prompts

- Los textos del screenshot que has puesto de littlw big planet antes, salen con los textos cortados por arriba en las letras minúsculas
- Aiguen cortados los textos

## Execution metadata

- Date 2026-12-20
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
