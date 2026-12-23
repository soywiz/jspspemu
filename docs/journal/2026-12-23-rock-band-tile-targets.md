# Grouping independent filtered tiles by framebuffer

## Problem

After bounding filter reads, the tiles still alternated between disjoint RGB565 and RGBA8888 targets. WebGPU ended and submitted the passes on almost every switch. The existing grouping recognized only tiles that shared an identical RAM texture range.

## Change and verification

Allow the grouping to include resident textures whose immutable snapshots are already retained by the local transfer. One shared RAM texture is still required for any RAM-backed tiles in the same run. Retain the guards for overlapping targets, depth, stencil and lighting, the order within each target, and the final draw. Filtered tiles use these same checks.

Before the change, the four-tile regression left an eligible mixed run in its interleaved order. It now groups the independent targets. Existing tests also confirm that reading different RAM ranges or drawing to overlapping targets keeps the original order. Build, 656 unit tests, 12 player/server tests, 19 PSP graphics cases and 27 WebGPU restore tests passed.

A 4× song run from slot 2 averaged 48.8 FPS compared with 37.3 in the prior replay and reached 585 points with button input. Tracing found 3,174 WebGPU render submissions over 93 frames, about 34 per frame. The earlier capture found 4,612 over 71 frames, about 65 per frame. Further performance work is needed to sustain full speed, particularly for tiles that still hit the wrapped-row barrier.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
