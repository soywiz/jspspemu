# Avoid three framebuffer downloads per Metal Slug selector frame

## Problem

The selector copied the 480 × 272 scene from a 512 × 512 texture using a single through-mode sprite. The [gameplay optimization](2026-12-20-metal-slug-framebuffer.md) covers triangles. A 1:1 sprite still read across the eDRAM boundary and resolved both display buffers.

## Change and investigation

In Fast mode, bound top-aligned 1:1 vertical copies with two extra rows for filtering. Keep the existing tighter power-of-two reduction bound. The first prototype stopped the readbacks but blurred the entire screen. Resident images bypassed the scaled sprite shader that had sampled the original texture at pixel centers. Preserve those sampling rules when a wrapped texture fits in GPU memory because only its visible rows are needed.

Both images are frame 3 after loading the same local slot 2 at 2×. The squares in this old texture disappear when the game [redraws the menu labels](2026-12-20-metal-slug-symbols.md).

| First GPU prototype | Corrected GPU copy |
| --- | --- |
| ![Soft lettering and filtered helicopter edges](images/2026-12-20-metal-slug-menu-copy/before.png) | ![Crisp lettering and helicopter edges matching the original frame](images/2026-12-20-metal-slug-menu-copy/after.png) |

## Verification

With no input, the same 16 reports averaged 30.00 and 29.96 FPS at 100% speed. Draw sync dropped from 532.47 to 33.39 ms per second. Readbacks and color reuploads each fell from 90 per second to zero. Frames 3, 55 and 130 matched the original PNGs byte for byte. The other two PNGs differed in animated regions, including the helicopter and soldiers. Frame 10 also matched an independent earlier run.

The unit case failed on the original full-height capture. The WebGPU test initially mixed the red and green columns and now checks every sample across 128 host pixels. The build, 347 unit tests, server check, 14 PSP graphics cases and 15 standalone edge tests passed.

On the production player I opened and closed the single-player submenu, restored slot 4, jumped, shot enemies and crossed onto the bridge at 30 FPS with 200 points. Moved the European disc from `0. no-boot` to `ingame`.

## Limits

Only the first Metal Slug mission and collection menu were verified. Repeating V coordinates and unrecognized layouts keep the previous fallback.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
