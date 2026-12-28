# Measure Wasm dispatch between separately compiled regions

## Investigation

The CPU profile after the depth clear fix found substantial time in the Wasm table dispatcher. Blocks within one region already link through direct tail calls. The trial added a checked indirect tail call between regions. Each exit checked for remaining guest cycles and a live table entry before calling the target. Tested a variant for fixed destinations and a variant that also included register jumps.

## Verification

In an alternating Node benchmark, two integer regions made up a loop that ran two million iterations. All variants returned the same registers. The median fell from 13.82 ms to 10.76 ms for fixed destinations and 10.98 ms when register jumps used the same path.

The Chrome result reversed the synthetic result. At 4× with WebGPU and xBRZ textures, the same Resistance: Retribution checkpoint and input produced the following 180-vblank windows. Each variant ran twice in alternating order, presented 177 frames per replay and generated zero JavaScript regions.

| Dispatch variant | Cold window | Warm window |
| --- | ---: | ---: |
| Existing dispatcher | 4.640–4.731 s | 3.856–3.975 s |
| Indirect tail calls for fixed destinations | 5.005–5.113 s | 4.162–4.212 s |
| Indirect tail calls for fixed and register destinations | 5.289–5.350 s | 4.383–4.440 s |

Both indirect-tail-call variants were slower in the gameplay replay.

A separate trial initialized empty table slots with a small Wasm function that returns the unused cycle budget. This allowed the dispatcher to make its indirect call without first checking for null. The isolated browser prototype ran in 3.804–3.924 s warm against 3.961–3.985 s for its controls. An implementation with an initializer check and a fallback for older engines passed the missing-entry and invalidation regression. In the matched browser retest it ran in 3.941–3.951 s warm against 3.939–3.962 s for its controls. The cold ranges also overlapped. The first timing improvement did not reproduce, and the implementation was removed before publishing.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
