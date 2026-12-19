# Avoid wrapping across framebuffer slice boundaries at high resolution

## Prompts

> valkyrie profile tiene un montón de líneas artifact

> en el menú ya se ven artefactos

> ahora ya no se ven

> lo has arreglado como en ppsspp?

## Problem

The Lenneth title screen has seven thin vertical seams at 2×. They disappear at native resolution. A GE trace showed eight through triangle strips, each mapping a 64-texel repeat period to 60 screen pixels. Each advances the VRAM pointer by 256 bytes and U by 64. Native centers stay inside the slice, but extra bilinear samples at higher resolutions blend the opposite edge of the same slice.

## Investigation and change

The sprite correction missed these four-vertex triangle strips. Switching the sampler to clamp globally would also lose the nonzero U origins. Jpcsp (00ac4d6daedd89c0492093ae83fb0d3d819af414, RendererTemplate.java) wraps through U by texture width. PPSSPP (cde820ca0632f70551369189e8f29146da5858c1, SoftwareTransformCommon.cpp) has a compatibility option to move quad UV corners inward. Its compat.ini mentions this game's last video, which does not establish how this particular scene looks there.

In Fast mode above 1×, recognize a single aligned period in a narrow, linear VRAM view. Pass its normalized end in textureScale.w and constrain the horizontal filter footprint in the shader. Keep the existing GE plane and repeat handling for the interior. No disc identifiers are involved.

## Verification and risks

- A two-slice WebGPU test initially read 53039 instead of 65280 on a solid green join. All four edge tests passed after the change, including deliberate repeats and the precise path.
- Built the app and passed 293 unit tests and 17 targeted PSP GPU cases covering strip geometry, texture coordinates, render targets, mirrors and filtering.
- Compared slot 1 in an isolated browser. In a 2× title frame the largest channel difference on flat light backgrounds at the joins fell from 60 to 0. The first probe read the active target instead of the displayed one. Restore also reset the requested scale to 2×. Repeated with the displayed surface and verified actual 1×, 3× and 4× sizes. No repeated vertical lines were visible. An equal-neighbor scan can still detect isolated details in lettering.
- This is a high-resolution heuristic. A single aligned VRAM period could intentionally wrap at its outermost subpixels. Partial and repeated periods, 3D geometry, native scale and precise rendering are unchanged. Gameplay beyond the menu needs further verification.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
