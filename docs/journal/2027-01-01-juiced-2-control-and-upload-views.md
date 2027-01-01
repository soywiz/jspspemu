# Reuse control-point and upload views in the GE worker

## Profile and change

A Chrome V8 trace of the late HIN checkpoint sampled 285 ms inside patch tessellation and 290 ms inside clipping after the first 60 guest VBlanks. The CPU worker was idle for 2,320 ms of the 3,750 ms sampled window. Geometry append alone accounted for 57 ms of GE self time. The worker timings cover parallel activity.

Reuse the float, word and byte views for decoded patch controls. Clear the active range before decoding and copy controls into retained mesh entries so later draws cannot alter their cache keys. Construct the tessellated vertex layout on a mesh miss. At upload time, copy existing byte and unsigned index views directly into their corresponding views of the staging buffer. Transfers can also copy a byte chunk directly when it covers the complete saved view.

Numeric patch keys, cached packed-strip indices, a precomputed margin for integer clip positions and bulk patch index expansion were tried separately. Their timings overlapped the stock worker. Sharing tessellation plans on top of the view changes also overlapped the updated worker. Reusing the control and upload views together gave a repeatable improvement without changing shader source or staging bytes.

## Verification

The focused regressions fail with the former GE code. They check that back-to-back patch draws reuse the same control view, that a smaller draw hashes only its own controls after a larger draw, and that cached meshes survive scratch reuse. The upload test checks view identity, aligned addresses and exact vertex, index and plane bytes. A differential harness generated 2,500 meshes on each revision using a persistent patch buffer, varying indexing, formats, subdivisions, signed zeros and nonfinite values. Vertex bytes, element bytes and bounds matched. The production build, 1,830 unit tests and 15 server checks passed. Six PSP patch, primitive, clipping and mipmap fixtures passed with both Wasm and the interpreter.

Chrome replays used the same local checkpoint at guest VBlank 12,915, split workers, xBRZ and demand-only Wasm. Each run started in a fresh browser context with no compilation hints in the checkpoint.

| Replays | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks | Updated longest interval |
| --- | ---: | ---: | ---: |
| 240 VBlanks at 3×, three alternating pairs | 56.50–56.70 | 57.06–57.46 | 184.25–185.44 ms |
| 600 VBlanks at 3×, one pair | 58.47 | 58.87 | 185.05 ms |
| 240 VBlanks at 4×, one pair | 55.64 | 56.63 | 186.43 ms |

Every 240-VBlank run presented 239 images, and both longer runs presented 599. The final images matched byte for byte within each comparison. JavaScript dynarec compilations and Wasm compilation failures both remained at zero. The first dense 60-VBlank window after startup reached 54.35, 55.04 and 54.44 FPS in the 3× update. It still falls below 55 FPS in some replays.

A Driver 76 street replay at 4× reached 59.53 FPS after startup, alongside 59.65 and 59.75 FPS in its controls. The updated longest interval was 140.32 ms, with 238 images across 240 guest VBlanks. The updated final image differed from the first control by 5,919 pixels, with a maximum per-channel difference of nine. The two controls differed by 5,605 pixels with the same maximum per-channel difference.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
