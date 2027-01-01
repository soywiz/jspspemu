# Reduce matrix setup during GE clipping

## Investigation

Replayed 360 guest vblanks from the Spider-Man 3 library fight at vblank 20058. Chrome used Wasm, separate CPU and GE workers, WebGPU and xBRZ. Two warmed replays presented 49.10–50.23 FPS at 4× and 50.03–52.16 FPS at 1×. The first runs had vblank intervals of 287 ms at 4× and 274 ms at 1×. Both scales generated zero JavaScript dynarec regions and reported zero Wasm failures.

The warmed 4× trace recorded 1,080 GE enqueues, 1.88 s inside their synchronous CPU calls, and about 2.17 s inside GE render on a 7.18 s replay. The measurements overlap. A separate V8 sample attributed about 281 ms of a warmed GE worker run to preparing exact position transforms. Nearly all of that sampled time was on the line extracting the matrix exponents for each draw that needed exact clipping.

Delaying the optional linear-mesh pipelines until 120 presentations, testing a conservative interior shortcut in the strip shader, and reusing temporary CPU clipping flags all stayed within the pacing variation of the controls. The 4× comparison against the shader before the near-plane correction also overlapped the corrected build.

## Change

Read the exponents directly from the existing 32-bit view of the matrix instead of converting every element back to its bits through a typed-array callback. The helper uses the same signed-zero, subnormal, infinite and NaN handling as matrix multiplication. The clipping calculations and exponent snapshot lifetime are unchanged.

## Verification

- The updated regression failed before the change with 11 float-to-word conversions during setup. It requires zero conversions and compares output against the exact GE dot product for a matrix at a nonzero buffer offset, including a change to the matrix's exponent.
- In the Node benchmark, 240,000 position transform preparations and evaluations took 264–297 ms before and 68–119 ms after, with identical output checksums in all runs.
- In the final alternated Chrome replay, both controls and the changed build presented 358 frames per run. The two warm controls took 6.802 s and 6.637 s. The changed warm run took 6.688 s. First-run results were 7.653 s and 7.520 s for the controls and 7.479 s for the changed build. Warm frame times remained within the control range, with a first-run gap of 261 ms. The matched capture from each run was byte-identical.
- The production build, all 1,828 unit tests, 15 local server tests and five Wasm PSP clipping, depth and strip fixtures passed.

## Execution metadata

- Date: 2027-01-01
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
