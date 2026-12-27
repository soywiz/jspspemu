# Reuse storage in VFPU geometry, packing and comparisons

## Problem

Quaternion products, packed conversions and several less common VFPU instructions still constructed temporary arrays. Generated JavaScript also passed fresh arrays to vector comparison, partially aligned quad transfers and constant writes with an unknown destination prefix.

## Change

The remaining geometry and packing handlers use cached register maps and reusable operand storage. Packed conversion reports how many result lanes it wrote. Quaternion multiplication retains the three unprefixed results and evaluates the prefixed final scalar before any aliased writes. The interpreter, JavaScript dynarec and Wasm dispatcher share a register-indexed comparison path that preserves the VFPU condition forwarding and read hazard. Generated JavaScript passes a register number to partial quad transfers and uses the existing scratch-backed helper for constant writes with an unknown mask.

## Verification

- The quaternion and packing regression failed on the old use of `Array.prototype.map`. Its first patched run exposed uninitialized lanes in the test's identity quaternion. Explicitly initializing all four lanes isolated the actual code path. The corrected test passed with both `map` and `push` disabled.
- The production build, 672 unit checks and 12 serving checks passed. All 33 VFPU PSP fixtures passed on all three backends, including overlap, packed conversions, rotation, colors and VFPU branch hazards.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
