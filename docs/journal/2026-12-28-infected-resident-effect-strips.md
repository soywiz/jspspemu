# Keep the Infected effect textures on the GPU

## Problem

The European release still took over six seconds to replay 180 vblanks in the first tutorial street after the [destination blend fix](2026-12-28-infected-doubled-source-blend.md). A GPU-worker sample attributed about 3.9 of 6.3 seconds to synchronous canvas reads. The game used three tightly packed RGBA8888 render targets at 480 × 272, 240 × 136 and 120 × 68. Power-of-two texture heights made the declared views extend into adjacent eDRAM regions. Full-view capture failed or resolved pending writes that the effect strips did not sample.

## Change

Determine the required source rows for filtered, through-mode strips sampling a packed color target. Check the nondegenerate triangles, their horizontal edges and the GE texture plane before bounding the capture. Apply the existing framebuffer snapshot path to the sampled rows and retain the far edge for bilinear repeat. The CPU keeps its existing VRAM visibility rules. The lower-width and padded views retain their declared texture dimensions.

A probe using only the three traced addresses and row counts demonstrated the benefit. The production implementation derives the row count from the draw and texture state. The first geometry trial required V repeat and missed the game's clamped draws. The trace showed clamp on both axes and two minification settings, both using bilinear filtering on level zero.

## Verification

Restored slot 5 at vblank 21117 in Chrome WebGPU with the dedicated Wasm compiler worker. Repeated the same movement and attacks for 180 vblanks with xBRZ textures. Each run presented 179 frames with zero generated JavaScript regions and no error dialog.

| 4× replay | Control | Bounded capture |
| --- | ---: | ---: |
| After warmup, normal speed | 6.272–6.435 s | 3.004–3.008 s |
| After warmup, turbo | 6.211–6.245 s | 2.784–2.792 s |
| Longest warm interval, normal speed | 77–81 ms | 36–41 ms |

Two paired captures of the final 4× frame were identical byte for byte. At 1×, the same warm replay went from 6.281 s to 2.999 s, and turbo went from 6.201 s to 1.545 s. The paired 1× captures were also identical. In separately instrumented 4× passes, synchronous canvas reads dropped from about 1,080 to six in the matched window.

The shorter route ended with a tutorial card open. A second 4× route closed the card, aimed, fired both weapons and moved the camera. The following 300 vblanks took 10.468–10.543 s in the control and 5.009–5.010 s with the fix. Each replay presented 300 frames, and the final captures matched byte for byte.

The old code failed the new resident-source test. The regression checks the last row of the producer, the next row, the mirrored bilinear tap, the clamped mode and fallback for shapes that fail the geometry check. The first cold replay still had an interval of roughly 200 ms. Later missions and multiplayer remain outside this check, so the ISO stays in `ingame`.

The build passed, along with all 1,209 unit tests and 12 serving tests. The triangle strip, precise 2D linear filtering, texture size, exact texture and blend fixtures passed in Wasm and the interpreter.

The full Wasm run for this revision passed all 815 integration cases.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
