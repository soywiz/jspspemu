# Restore pitched color and stencil targets at native size

## Problem

The CPU framebuffer restore expanded pitched color targets and their stencil plane before uploading either one. A 512×272 RGBA8888 target with a 516-pixel stride at 4× sent 8.5 MiB of color and 2.125 MiB of stencil. Its four padding pixels per row are outside the target. They can belong to another drawing surface.

## Change

Pack the visible source bytes from each VRAM row and use the existing GPU restore shader to expand color and stencil. The shader receives the native rows with no guest pitch between them. The stencil copy still covers the full GPU subresource, as required by WebGPU. The single upload contains 544 KiB for the measured target, one-twentieth of the previous traffic. [WebGPU texture copy validation](https://www.w3.org/TR/webgpu/#abstract-opdef-validating-gputexelcopytextureinfo)

## Verification

- The regression failed before the change with 11,141,120 bytes uploaded. It passes at 557,056 bytes and checks the scaled color and matching stencil at the first row, the first row after the padded interval, and the final row. All 38 framebuffer restore tests passed with Deno and Apple WebGPU. The new regression and two adjacent restore tests passed in headless WebKit and Chromium.
- In headless WebKit, alternated the existing and new restores for the same 4× target. Each sample submitted 18 full restores and waited for the GPU at the end. Eight samples per build gave median submission time of 90.49 ms before and 2.36 ms after, and median completion time of 93.87 ms before and 5.88 ms after. This microbenchmark isolates repeated restores of a pitched target.
- The production build, 1,543 unit tests, and 14 local server and player tests passed.
- The 600-vblank Attica combat replay in headless WebKit with Wasm and post-processing disabled recorded 44.8–45.7 FPS warm at 4× on the control and 40.5–45.5 FPS on the candidate. A 1× candidate run recorded 52.4 FPS warm. The control trace contained no pitched CPU stencil restore in this scene. The repeated restores at full resolution used tightly packed RGBA8888 targets. This change addresses a separate upload cost and leaves the 60 FPS target open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
