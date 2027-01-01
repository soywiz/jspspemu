# Reuse projected texture coordinates in GE triangle lists

## Investigation

Juiced 2 draws much of its track as small tessellated patches. In a 4× replay on `ca5060dd`, a census counted 60,000 completely visible patches, with 3,870 lists above 48 indices. Only 1,776 of those passed the texture, stencil, and feedback conditions for a single shared draw. Combining the compatible patches made the replay slower. The two native-blend variants reached 56.96–57.09 FPS after the first 60 VBlanks, against 57.87–58.04 FPS in the adjacent controls.

Precomputing the frustum planes, caching the native blend decision, sharing patch index arrays, reusing mip uniforms, and eliding render-pass state setup overlapped their stock controls or slowed the route. Copying texture data into a Wasm SIMD comparison buffer also overlapped adjacent measurements. One 4× stock repeat in that experiment reached 49.73 FPS. The surrounding stock runs recovered, and the final pixels matched.

## Change

Use the existing per-batch vertex cache for texture-plane setup on triangle lists whose reference count exceeds the vertex count. Those lists repeat an index, so the renderer can reuse the vertex's screen position, reciprocal W, and texture coordinates. Keep the existing reuse for strips and fans. Each draw clears the cache before projecting its own vertices.

## Verification

The regression fails on the previous worker with six projections for a four-vertex triangle list. The updated path projects four vertices and produces the same planes as the equivalent strip. A differential harness checked 1,800 deterministic batches across through and projected positions, generated texture coordinates, integer and float texture inputs, exact coverage, and out-of-range indices. Both versions produced the same 981 valid results and rejected the same remaining batches.

A 4× census counted 647,656 projections in the first 120,000 texture-plane setups on the control and 566,663 with the change, about 12.5% fewer. The two instrumented runs encountered about 705,000 vertex references each. The production build, all 1,830 unit tests and 15 server checks passed. Eight PSP primitive, clipping and mipmap fixtures passed separately on Wasm and the interpreter.

The local Juiced 2 checkpoint started at guest VBlank 12,915 with xBRZ, split workers and demand-only Wasm in Chrome. Each run opened a fresh browser context. The snapshot contained no compilation hints.

| Juiced 2 replay | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks |
| --- | ---: | ---: |
| 240 VBlanks at 4×, three alternating pairs | 57.41–57.48 | 57.12–57.97 |
| 240 VBlanks at 3×, one pair | 57.52 | 57.77 |
| 600 VBlanks at 4×, one pair | 58.85 | 59.17 |

The first dense window in the 600-VBlank replay rose from 54.15 to 55.32 FPS. In the shorter 4× replays, the same window reached 54.57–55.93 FPS with the change. Every short replay presented 239 images, and both longer runs presented 599. The final images matched byte for byte within each comparison. The longest interval with the change was 187.48 ms. All runs had zero JavaScript dynarec compilations and zero Wasm failures.

The Spider-Man 3 library replay at guest VBlank 20,058 used a fixed camera and 4× rendering. Both stock runs reached 57.97 FPS after the first 60 VBlanks, and the updated run reached 58.19 FPS. All three presented 238 images across 240 guest VBlanks, with byte-identical final captures. The updated longest interval was 262.36 ms, within the controls' 262.28–264.08 ms. JavaScript dynarec compilations and Wasm compilation failures both remained at zero.

A separate trace of the earlier library checkpoint at guest VBlank 15,098 recorded a 270 ms initial interval. The GE worker spent 268 ms idle. The CPU worker sampled 86 ms inside instruction interpretation and 41 ms inside demand-region preparation. The Wasm compiler worker sampled 100 ms inside compilation. These samples cover parallel activity. The first-interval cost in Spider-Man 3 still needs work.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
