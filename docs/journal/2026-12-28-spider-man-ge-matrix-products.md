# Reuse operand exponents in GE matrix products

## Problem

Restoring Spider-Man 3 slot 1 and replaying the first combat encounter at 4× changed the active transform about 138,000 times across the replay and its lead-in. The renderer combined the view and world matrices, then multiplied the result by the projection matrix. Each output element decoded the same operand exponents again. The view was the identity throughout the measured scene.

## Change

Read exponent bits directly from the matrices' existing Float32 storage and reuse each operand exponent across its four dot products. The identity path truncates normal coefficients to the GE's float24 format and emits positive zero for either zero sign. Subnormal and non-finite coefficients use the ordered GE dot-product arithmetic. Output views sharing either input buffer retain the sequential reads.

## Investigation

- The trace contained about 55,000 nonconsecutive repeats within the same presented frame. A 128-entry cache of exact world transforms under the current view and projection caught about 32,000 repeats. The matched warm replay median stayed at about 2.77 seconds. Adding the cache to exponent reuse changed the median by about 5 ms, within replay variation.
- A first implementation converted each operand through the existing scalar bit cast once and added the identity path. Its balanced warm comparison gained 0.8%. The final version reuses integer views of the matrix storage. In the regression, dense inputs require 16 scalar conversions for the final results and identity inputs require none.
- The earlier [Driver 76 trial](2026-12-27-driver-76-ge-matrix-exponents.md) showed that a faster isolated matrix kernel did not predict whole-game throughput. This comparison uses complete browser replays of the affected scene.

## Verification

- The regression failed against the original matrix path. It checks every result against ordered GE dot products, including signed zeros, subnormals, infinities, NaNs, a matrix view with a byte offset, and an output aliased to an input.
- In the six-launch Chromium comparison of the integer-view path at 4× with xBRZ, the median matching replay fell from 3,116 to 3,031 ms cold and from 2,896 to 2,795 ms warm. Median warm enqueue wait fell from 685 to 641 ms. Every replay recorded 378 enqueues, 156 presentations and a byte-identical capture. The warm throughput gain for this sample is 3.6%. The scene still takes longer than its approximately 2.10 seconds at the original rate.
- Repeated the comparison with the final build and reversed order. All eight replays again matched the enqueue count, presentation count and capture. The warm median fell from 2,864 to 2,833 ms (1.1% higher throughput) and the warm enqueue wait from 677 to 651 ms. Cold launch results varied between comparisons.
- The production build, 955 unit tests, 12 serving tests, 121 standalone WebGPU tests, and eight selected PSP graphics fixtures passed. The fixtures covered matrix transforms, depth precision, GE context, lighting, shade mapping, clipping, and texture sampling.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
