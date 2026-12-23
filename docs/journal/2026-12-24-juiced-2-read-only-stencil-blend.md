# Blend against read-only stencil without copying destination color

## Problem

The first HIN race repeatedly draws RGBA8888 geometry using destination stencil as its source blend factor. Stencil writes and dithering are disabled, and the destination color is added with a unit factor. The existing feedback path copied both full attachments for each triangle.

## Change

In Fast mode, take one depth/stencil snapshot per eligible batch and use the GE integer blend term in the fragment shader. WebGPU adds the existing RGB value for a unit destination factor or discards it for a zero factor. Both cases preserve the GE's RGB8888 saturation. The path is limited to draws with read-only stencil, full RGB writes, and the ordinary copy logic operation.

The initial test used the zero-factor case. Tracing DFIX in the game showed a white destination factor, so the final path also implements the exact additive case. The new effect occupies the high bit of the shader mask. The specialized shader pipeline constants must carry that mask as an unsigned value, as the Metal validation failures showed.

## Verification

- Two WebGPU regressions compare Fast and precise output pixel for pixel on overlapping rectangles that sample different stencil values. They check both destination factors and saturation with a unit destination. Fast uses one stencil copy and zero color copies for the blend batch.
- The production build, 662 unit tests, 12 player checks, 60 WebGPU edge checks, 29 framebuffer restoration checks, and nine selected PSP integration cases passed.
- Alternating slot 4 replays of the HIN race at 4× averaged 15.4 presented FPS before the change and 27.5 FPS after it. Guest speed increased from 25.6% to 45.9%. Copies fell from 192 each of color and stencil per presented frame to zero color copies and eight stencil snapshots. The title still needs further speed work at 4×.
- Captures at vblank 53786 were byte-identical with and without the new blend path.

## Execution metadata

- Date — 2026-12-24
- Provider — OpenAI
- Model — gpt-6.2-sol
