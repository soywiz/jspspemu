# Share one framebuffer copy across a disjoint grid

## Problem

The final dithered RGBA pass in Sonic Rivals 2 consisted of 240 triangles over 15 screen columns. WebGPU copied the entire 960 × 544 scissor before every triangle to provide the destination color for the GE blend equation.

## Investigation notes

An experimental native blend with dithering before source-over was fast but changed colors. Its normalized RMSE was 0.00677 on the first matched frame. Inspection of the strip showed that its columns never overlap and only degenerate triangles connect them.

## Change

In fast mode check that an unskinned strip at unit clip W forms ordered columns with strictly decreasing Y, and that connectors repeat both endpoints. For these strips every sample sees the same initial destination. Submit the triangles together after a single copy and keep the original integer blend and dither order. Per-triangle texture planes, stencil increments, folded or overlapping strips and other transforms retain their prior path.

## Verification

The build, 319 unit tests, the WebGPU strip shader test and seven PSP WebGPU tests covering blends, depth, dithering and stencil passed. The new tests exercise an invalid connector, horizontal overlap, reversed Y, changed Z and a perspective transform. From [the same isolated start](2026-12-20-sonic-screen-tiles.md), 2× browser telemetry showed one feedback copy per presentation and 20.56 FPS over 16 seconds, up from 13.61. The third presentation matched the original image exactly. Irregular meshes still pay the per-triangle cost.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
