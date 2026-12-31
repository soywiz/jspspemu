# Track GE color writes below the LCD boundary

## Problem

The GE command scanner marked only 272 rows as pending color writes even when WebGPU would render a taller surface. A queued write to row 300 of a 320-row target could be missed when the command stream next jumped to that VRAM address. The same range check protects texture, palette and transfer reads. Vice City Stories uses a [512×320 target](2026-12-19-vice-city-render-height.md) in the opening mission.

PPSSPP estimates framebuffer height from the region, viewport, pitch and scissor. Jpcsp decodes the inclusive region end before applying its draw bounds. This change reuses the existing jspspemu height decision, including the exception for a narrow projected effect in an LCD-height viewport. [PPSSPP framebuffer sizing](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L276-L318) · [Jpcsp REGION2](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L4237-L4248)

## Change

Use the same render height in the color dependency tracker and WebGPU allocation. The tracker intersects that height with the existing scissor and any per-draw bounds. Its range cache checks viewport scales and through mode when the region could extend below the LCD. The depth limits retain their existing calculation.

## Verification

A synthetic GE list draws and queues a tall surface, jumps to its 301st row and fetches the command written by the renderer. The regression initially failed with a stale command. A second regression tests the last in-bounds word, the first word outside the right and bottom edges, and cache invalidation when the viewport width or transform mode changes. Both regressions failed with the old height bound and passed with the shared calculation. The first version of the list fixture needed an uncached RAM upload and an explicit batch boundary before the jump to exercise the queued-write path.

The production build, 1,789 unit tests, 14 local server tests and the focused 151-case Deno WebGPU run passed. The sandboxed server check could not bind a local test port and passed when rerun with loopback access. Five render target, transfer and list fixtures passed in each of Wasm and the interpreter.

Started the European Vice City Stories disc at 4× in headless WebKit and saved a local state before mounting the motorcycle at Fort Baxter. Replayed 300 guest VBlanks from that state at normal speed with xBRZ and separate workers. In WebKit, both builds presented 149 images at 29.08 FPS on the first pass and 29.81 FPS on the repeat. The repeat in Chrome also reached 29.81 FPS on both builds. The minimap and bottom mission text rendered in the test ride. Warm WebKit captures showed the same position with small rendering differences. The cold captures also differed in pose or camera, so the retail measurements do not establish pixel equivalence. All passes recorded zero JavaScript dynarec compilations and zero Wasm failures.

The first Chrome launch of the change had a 790 ms interval. A fresh launch of the same bundle peaked at 156 ms, close to the 154 ms control. The start-up outlier remains unexplained. Installed Safari and later areas of the game were not tested.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
