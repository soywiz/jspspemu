# Keep the RGB565 blur footprint at native rendering scale

## Problem

The first HIN race in Juiced 2 was considerably slower at 1× than at 4×. The [existing RGB565 footprint check](2026-12-27-juiced-2-rgb565-blur-bands.md) was gated to scales 2 and 4. At 1× the GE treated the full declared texture as sampled and split draws when it overlapped the adjacent blur surface.

## Change

Use the same footprint for native-scale integer sprites with matching RGB565 surface pitches, clamp addressing, bilinear filtering and a one-to-one vertical span. The bound includes the final bilinear tap. The GE still splits before a sample that can reach the adjacent target. The RGBA and projected CLUT32 tiles keep their existing scale requirements.

## Verification

The regression submitted two transfers for adjacent blur sprites at 1× even when the filter stayed within rows 0–135. It now submits one transfer for that range. Sampling row 136, using repeat addressing or disabling fast rendering still splits the transfers.

Chrome replayed 160 guest vblanks from slot 4 with Wasm, WebGPU and xBRZ textures. The alternating samples each presented 159 frames. Final warm captures had matching fingerprints.

| Native-scale replay | Cold | Warm | Warm WebGPU submissions |
| --- | ---: | ---: | ---: |
| Control | 11.223–11.396 s | 10.881–11.418 s | 14,523 |
| Bounded blur footprint | 5.726–5.804 s | 5.270–5.526 s | 2,240–2,245 |

The production WebGPU worker replayed the same state in 5.344 s warm at 1× and 3.207 s at 4×. Both retained the matching capture fingerprint for their scale and generated zero JavaScript CPU regions. The build, 1,218 unit tests, 12 serving tests and six Wasm PSP fixtures passed, covering RGB565 blend and textures, render-target copies, overlapping transfers, texture planes and guard-band clipping.

The race stays in `5. slow`. The improved 1× replay still runs below the original frame rate and takes longer than the 4× replay in the earlier [clipping cache comparison](2026-12-28-juiced-2-clip-input-reuse.md).

## Remaining native-scale cost

A matched warm comparison after the blur change counted 2,245 submissions at 1× and 2,253 at 4×. The native-scale run made 339,571 draw calls, compared with 284,098 at 4×. The 4× renderer buffered 56,846 texture planes into grouped draws. The native-scale renderer used individual draws for those textured triangles, with GE edge expansion and fragment coverage per primitive. Neither run made a destination feedback copy. A native-scale batching change must preserve the GE coverage before it can replace those draws.

A prototype stored each triangle's screen coordinates, expansion parameters and edge equations in the existing WebGPU geometry buffer. The vertex shader read the triangle's own expansion, and the fragment shader still tested its GE edges. The draw count fell from 339,456 to 291,725 with the same warm presentation count, submission count and final screenshot fingerprint. The matched warm comparison took 5.370 s in the control and 5.360–5.368 s in two trial runs. One separate control presented one fewer frame and was excluded from that comparison. Cold runs took 5.771–5.946 s in the control and 5.739 s and 11.051 s in the trial. The native-scale renderer retains the existing draw path.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
