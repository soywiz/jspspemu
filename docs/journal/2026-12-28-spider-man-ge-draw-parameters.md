# Measure draw parameter packing in Spider-Man 3

## Investigation

The first combat checkpoint at 4× used 150,645 WebGPU draws during the measured replay and its lead-in. Of these, 132,927 could skip the uniform fields for software color and texture interpolation, destination feedback, light descriptions, and skinning. The trace used vblanks 8818–8944 from the same save slot with xBRZ.

Reordering the optional fields reduced common draw bindings from 1,280 to 1,024 uploaded bytes after dynamic-offset alignment. In a matched cold replay, uniform uploads fell from 204,268,544 to 170,239,232 bytes. Moving mip levels above the base level into the existing geometry storage reduced uniforms further to 131,674,112 bytes while increasing geometry uploads by 7,972,128 bytes. Neither layout gave a consistent improvement in whole-scene throughput across the comparisons. The storage variant also added a fragment-stage lookup on mipmapped draws.

The ambient-light shader trial skipped normal and eye-vector work when there were no enabled lights. Its matched warm median was 2,882 ms, compared with 2,776 ms for the original worker in the same comparison. The equivalent preparation variant without the shader shortcut took 2,915 ms in that comparison and 2,824 ms in an earlier comparison against 2,939 ms for the original. The result varied between series, and the shader shortcut and layout changes were set aside.

Some fresh workers submitted fewer than 378 lists at the start of a replay. One shader comparison presented 145 images instead of 156. Timings for these windows were excluded from the matched comparisons.

## Verification

- The final six-launch comparison kept the existing uniform layout and shaders. Its candidate prepared material colors from packed register values, updated the four changing entries of simple texture matrices, hoisted mip constants, and reused existing byte views while staging geometry. The warm median rose from 2,776 to 2,805 ms. The cold median fell from 3,006 to 2,994 ms. All 12 replays recorded 378 enqueues, 156 presentations, and byte-identical captures. The preparation changes were set aside.
- A new trace of the original path compared 170,684 consecutive 512-word contexts across 628 transfers. The captures changed 2,221,840 words, about 13 per transition. The world matrix alone changed in 10,057 transitions. Vertex addresses, other GE registers, and matrix entries often changed together. A general register change list targets more of the observed traffic. The trace matched the enqueue count, presentation count, and capture of the verified scene.
- Rebuilt the web app with the experimental changes removed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
