# Evaluate VFPU reciprocals and square roots in Wasm

## Problem

The Rotterdam firefight in Resistance: Retribution used roughly 2.36 million unprefixed VRSQ, VSQRT and VRCP operations over 180 guest vblanks. The generated Wasm blocks called JavaScript for the approximation tables and exceptional-value handling.

## Change

Copy the existing approximation tables into host-only Wasm memory once per block cache. The compiled operations call a Wasm function for the same integer interpolation, exponent adjustment and result-bit truncation. It handles denormals, signed zero, infinity and NaNs before looking up a segment. The tables live after the serialized guest buffer. Prefixes inherited at runtime still use the existing VFPU path. [PPSSPP unary dispatch](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L648-L673) · [PSP exceptional inputs](../../data/pspautotests-disabled/tests/cpu/vfpu/nan_gen.expected)

## Verification

- Both new regressions fail on the baseline because the operations call the JavaScript helper. They now pass in shared and headless Wasm memory. They compare the bit patterns with the reference implementation across all 128 table segments, boundary fractions, exceptional values, overlapping registers and a return delay slot.
- For one million scalar operations in a shared-memory Node benchmark, the medians moved from 27.98 to 5.28 ms for reciprocal, 43.26 to 5.35 ms for reciprocal square root, and 42.30 to 5.34 ms for square root. Headless Wasm measured 41–45 ms before and 5.28–5.38 ms after. Result words matched in every run.
- In the matched Chrome comparison at 4× with WebGPU and xBRZ textures, the 180-vblank cold window took 4.702–4.726 s before and 4.664–4.683 s after. Warm runs took 4.011–4.025 s before and 3.852–3.885 s after. The runs each presented 177 frames and compiled zero JavaScript regions. The longest cold pauses remained around 190–201 ms. This scene remains below full speed.
- In turbo the warmed runs improved in all three pairs. The timings of the pairs differed with host load, including the final alternating set at 4.250–4.299 s before and 4.113–4.155 s after. Cold turbo timings overlapped across pairs.
- An instrumented replay reduced host calls for the three operations from 2,364,083 to 7,664. The 2,146 guest halfword values matched by vblank and order.
- The production build, all 1,185 unit tests and 12 serving tests passed. Eight PSP fixtures passed with both Wasm and the interpreter, including the exact-math, prefix, signed-zero and NaN cases. The first Wasm integration shard passed 155 cases, including the standalone WebGPU suites. Chrome ran the Sprite Sample on a fresh server with the emulator, GE and Wasm compiler workers active.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
