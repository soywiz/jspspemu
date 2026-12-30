# Avoid synchronous WebKit geometry mapping on cold frames

## Problem

The native WebKit trace of the first playable fight in Chains of Olympus at 4× stalled inside `GPUBuffer.getMappedRange()` while the renderer was preparing a large geometry submission. The stall occurred even with optional shader specializations disabled. The [pipeline investigation](2026-12-30-webkit-solid-sprite-pipeline.md) also measured a pause during other WebGPU calls after removing mapped uploads.

## Change

On WebKit, submit geometry and draw parameters through the existing ordered `queue.writeBuffer()` path for large batches. The renderer still uploads only the new geometry range, uploads parameters before draw submission and bounds outstanding work with its existing fences. Other browsers continue to use reusable mapped staging buffers for large batches.

## Verification

- The large upload regression first failed because the simulated WebKit submission allocated a mapped staging buffer. It now verifies geometry and uniform writes occur before filters and draws. The same test exercises staging and mapping failure on the other route.
- The web build passed. The 1,574 unit tests, 14 local server tests and three Wasm PSP fixtures passed. The fixtures covered the stencil write mask, rectangles and lines.
- A detached macOS WKWebView with fresh shaders measured a longest synchronous GE render of 9.73 s with mapped uploads. Of that time, 9.71 s was one `getMappedRange()` call. The direct-write build measured 3.49 s and recorded zero `getMappedRange()` calls in the traced interval. Several individual draw and bind operations still took around one second. The detached view advanced the guest but had no visible canvas, so these numbers measure render submissions.
- Two 360-vblank headless WebKit runs used the same saved fight, 4× render scale and DPR 2, with FSR, FXAA and frame generation disabled. The direct-write build presented 32.46 and 49.84 FPS. The mapped control presented 30.61 and 43.21 FPS. An earlier 600-vblank run with individual GPU calls instrumented measured 36.60 FPS on the repeated direct-write run and 38.55 FPS on the repeated mapped run. These laps differed in the number of frames the game generated and timing overhead. They do not establish an average FPS gain.
- All replayed runs reported zero JavaScript dynarec compilations and zero Wasm failures. Sustained 60 FPS at 4× and the remaining cold WebGPU stall are open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
