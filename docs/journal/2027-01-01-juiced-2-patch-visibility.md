# Skip clipping for fully visible projected patches

## Profile

A cold Chrome replay of the late first HIN race in Juiced 2 at 3× spent about 4,695 ms idle on the CPU worker and 313 ms idle on the GE worker in a 6,665 ms sampled window. The compiler worker was idle for about 6,600 ms. The GE profile attributed 715 ms to patch draws, 561 ms inside tessellation, and 917 ms to renderer clipping. These are inclusive samples from an instrumented run.

A separate probe in the same scene counted 66,983 projected mesh cache hits and 3,809 generated meshes after the first 60 VBlanks. Changing the control-point hash had overlapping throughput with the controls. Checking the original control bytes before decoding, alone and with bulk index copying, also overlapped subsequent controls. The diagnostic workers were discarded.

## Change

The renderer already rejects a cached projected patch whose bounding box lies beyond one clip plane. Extend the same box test to accept a patch when the box lies strictly inside all six planes and the viewport stays within the GE guard band. Continue through the existing clipper for mixed boxes, uncertain precision and unsafe viewports. Update the carried UV and normal before either shortcut so later draws inherit the same attributes.

## Verification

- The regression fails when the classifier only supports outside rejection. It passes with full-inside classification and checks a touching box, a rejected box, an unsafe screen viewport, depth clamping and a nonfinite transform.
- The production build, all 1,826 unit tests and 15 server checks passed. Six PSP Bézier, spline, line and clipping fixtures passed in Wasm and the interpreter.
- An instrumented 480-VBlank prototype replay checked more than 76,000 inside decisions against the full clipper and found no differences. Final scene crops repeated across control and production runs. The ending animation can vary between identical builds.
- Three alternating 240-VBlank replays at 3× started in fresh Chrome contexts from VBlank 12,915. The local snapshot contains no Wasm compilation hints. Each replay presented 239 images. Throughput after the first 60 VBlanks was 47.07, 45.70 and 44.61 FPS in the controls, and 47.14, 47.45 and 46.71 FPS with the change. Peak VBlank intervals on the changed build were 197.56–205.19 ms. All six replays reported zero JavaScript dynarec compilations and zero Wasm failures.
- Two longer prototype comparisons measured 51.90 and 53.60 FPS after the first 60 VBlanks, alongside 51.57 and 53.41 FPS in their controls. The track reached 60 FPS again later in those replays. The sustained target is still unmet in the dense segment.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
