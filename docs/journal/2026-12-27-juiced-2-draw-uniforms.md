# Pack WebGPU draw parameters according to shader use

## Problem

In the first HIN race, the GE records about two thousand WebGPU draws per displayed frame. The renderer uploaded a full draw structure for each one, including four light descriptions and eight bone matrices. The GPU-worker profile showed that uniform uploads took about 1.55 ms per frame in this scene.

## Change

Put light descriptions and bone matrices at the end of the shared TypeScript and WGSL layout. Upload the needed prefix for each draw. Illumination and environment mapping still receive the light descriptions, and skinned draws still receive the complete structure. The next draw can reuse the previous draw's unread tail. Each offset retains its WebGPU alignment, and the renderer still reserves enough remaining buffer space for the full binding.

## Verification

- The offset regression checks adjacent unlit, environment-mapped and skinned draws. It failed when every draw advanced by the full structure size. The existing rollover test still checks that geometry is uploaded only once across full-size uniform wraps.
- Four alternating 4× replays from slot 4 measured 40.2 FPS with full uploads and 41.4 FPS with packed uploads. Uniform data fell from 4.71 to 2.80 MB per displayed frame, and the uniform upload calls fell from 1.56 to 0.92 ms per frame. The race still runs below its original 60 FPS.
- Captures at vblanks 53786 and 53850 were byte-identical with full and packed uploads.
- The production build, 663 unit tests, 12 player checks, 90 WebGPU strip, edge and restore checks and six PSP integration cases passed. The rendering tests covered non-unit bone weights, lighting, environment mapping and stencil writes.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
