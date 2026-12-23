# Share projected framebuffer feedback across disjoint triangles

## Problem

Power Stone Collection's translucent meshes still copied the color target hundreds of times per frame after the copy region was reduced. The copies separate render passes even when consecutive triangles draw to different pixels.

## Change

In the scaled Fast path, share a destination snapshot among consecutive projected triangles when their conservative scissor bounds do not overlap or when identical vertices put them on opposite sides of a common edge. The common-edge check bounds projection error before relying on WebGPU's top-left coverage rule. A triangle that might overlap the current group starts a new snapshot. The group is limited to 16 triangles, and draws with per-triangle texture planes keep their own uniforms.

Precise rendering, antialiased draws, unbounded projections, and draws that read destination stencil keep their existing behavior.

## Verification

- The new 4× WebGPU regression produced three feedback copies before the change and two afterward. Its first two triangles meet at a diagonal, and its third triangle folds over an earlier one. The resulting pixels match the precise path across the sampled frame rectangle.
- The production build, 661 unit tests, 12 player checks, 58 WebGPU edge checks, and 39 PSP GPU integration cases passed.
- Replayed Falcon versus Jack from slot 5 in isolated Chrome at 1920 × 1088. Two samples with grouping disabled averaged 11.0 presented FPS, about 1,000 feedback copies per frame, and 32.1% guest speed. With grouping enabled, two samples averaged 13.4 presented FPS, about 795 copies per frame, and 39.3% guest speed.
- An initial measurement of rectangle-only grouping predicted roughly 10% fewer copies. The common-edge check handles adjacent triangles whose padded rectangles intersect. The remaining copies and pass switches still leave the first fight below full speed.
- In a five-second browser CPU profile of the same fight, the emulator worker spent about 678 ms waiting for GE replies in addition to its idle time. The GE worker spent about 4.3 seconds idle on the JavaScript side. JavaScript CPU execution had room to spare while rendering was delayed.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
