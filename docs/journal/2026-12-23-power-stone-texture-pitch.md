# Align native GE texture rows to 16 bytes

## Problem

Power Stone Collection's autosave notice drew several overlapping copies of each glyph. The corruption also appeared at native resolution and with precise rendering. The same notice was legible in PPSSPP.

The notice uses CLUT4 textures with a visible width of 16 texels and a programmed buffer width of 16. The glyph rows are stored at a 16-byte interval, equivalent to 32 texels in CLUT4. Reading them at an 8-byte interval interprets the padding as a second row and shifts the rest of the glyph.

## Change

Use the effective 16-byte-aligned pitch for native texel formats throughout GE texture capture, WebGPU decoding, and texture coordinate setup. Keep the visible dimensions from TSIZE. Preserve the full TBW field and apply the minimum row stride when the width field is zero and the texture has an address. Preserve the existing compressed mip fallback.

PPSSPP masks TBW and applies a minimum native pitch. Jpcsp uses the per-format buffer alignment reported by its hardware test. Applying PPSSPP's 11-bit width mask initially failed the PSP texture-size test at widths from 2048 through 32768 in both transform modes. The hardware result requires keeping all 16 bits before aligning the pitch. [PPSSPP texture decoder](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureDecoder.cpp#L227-L259), [Jpcsp buffer width alignment](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6120).

## Verification

- The new WebGPU regression used different palette colors in successive rows and an unrelated color in the padding. It read blue where the next glyph row should be green before the fix and passed afterward.
- The unit suite covers all eight native texel formats, zero and nonaligned widths, a width above 2048, and independent TSIZE. The production build, 661 unit tests, 12 player checks, 57 WebGPU edge checks, and 28 framebuffer restoration checks passed.
- The PSP GPU checks covered primitive rendering, palette addressing, render targets, stencil, texture formats, matrices, and mipmaps. The texture-size check passed on the revised build with the full TBW field.
- Both screenshots show Chrome at 4× internal resolution, 50 vblanks after loading slot 2, at vblank 1243. The four lines of the autosave notice are legible after the change.
- A slot 5 replay of Falcon versus Jack still presented about 11 FPS at 4×. The speed bottleneck persists in framebuffer feedback. The visual check covers the reported glyph problem and the opening match.

![Before, overlapping glyph rows in the autosave notice](images/2026-12-23-power-stone-texture-pitch/before.png)

![After, the four lines of the notice render at the correct pitch](images/2026-12-23-power-stone-texture-pitch/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
