# Keep grouped homogeneous VFPU dot products in Wasm

## Change

The Wasm compiler already recognized four consecutive VHDP.Q instructions that transform the same vector against consecutive matrix columns. That group called JavaScript even when it could run as an ordinary homogeneous transform. Reuse the native matrix emitter with the VHDP register order and an implicit one in the final component. Check all four results before storing anything. Scalar VHDP rules still apply to zero, underflow, non-finite results and prefixes, and the group still charges four instructions. Overlapping inputs and outputs continue to use individual instructions.

The [previous grouped implementation](2026-12-20-up-homogeneous-dots.md) documents the original game trace and the PSP reference behavior.

## Verification

- The existing regression now checks the group helper directly. Before the change it received the ordinary group, the prefixed group and the cancellation group. With the new emitter it receives only the prefixed and cancellation groups. The test still compares all register bits, verifies the insufficient-budget exit, and checks that aliased rows execute in order.
- A Node loop of 650,000 four-row groups produced the same register bits across both builds. Its warmed median went from 36.1 to 8.6 ms. The synthetic module grew from 379 to 1,049 bytes. The fast path emits more code and retains the original helper for unusual inputs.
- The production build, 1,246 unit tests and 12 serving tests passed. Six PSP hardware captures passed in both Wasm and the interpreter, including vectors, signed zero, generated NaNs, prefix handling, branches and GUM matrix operations.
- The Driver 76 Chromium replay at 4× and turbo presented 297 frames in every window. Both builds recorded zero calls to the grouped helper and generated zero JavaScript CPU regions. Warm times overlapped at 5.377–5.436 s for controls and 5.380–5.442 s for native grouping. The historical Up tutorial checkpoint was unavailable in the isolated browser, so the benchmark establishes the gain for the guest instruction sequence and does not measure Up's frame rate.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
