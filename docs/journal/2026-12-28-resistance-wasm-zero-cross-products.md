# Keep cross products with zero terms in Wasm

## Problem

After [moving normal cross products to Wasm](2026-12-28-resistance-wasm-vector-products.md), the Rotterdam checkpoint still called the cross-product helper about 576,000 times per replay. Sampling every 127th warm invocation found 4,538 cross products with at least one result lane where both products were zero. There were no sampled cancellations of nonzero products or non-finite differences.

## Change

Keep the first product for each VCRSP.T lane. For a difference with a zero result and a zero first term, the second term is also zero. The PSP accumulator has no terms in that case and returns positive zero. The fast path normalizes the sign before storing. A zero from subtracting nonzero terms still goes through the precise helper, as do non-finite and underflowing differences, prefixes and other exceptional cases.

## Verification

- The extended regression fails on the previous build because zero terms invoke the helper. It checks all-zero inputs and one zero component mixed with normal components. The mixed case overlaps its source and destination and produces negative zero in host arithmetic. Both cases match the interpreter's raw registers with the signed-zero normalization.
- A separate headless run matched the interpreter's raw registers and control state for 10,000 seeded inputs across seven opcodes, including partial overlap and prefixes.
- The headless loop of 500,000 all-zero cross products took 37.83–38.78 ms before and 3.15–3.57 ms after. For three normal results, the corresponding ranges were 2.66–2.86 ms and 3.14–3.33 ms.
- In paired Chrome replays at 4× with WebGPU and xBRZ textures, the first prototype used two comparisons to detect zero terms. Its normal cold window took 5.348–5.426 s against 5.181–5.219 s for the control. The compact check adds the magnitudes and compares the sum to zero. In a separate comparison, its normal cold window took 5.141–5.167 s against 5.208–5.261 s for the control. Warm normal runs overlapped at 4.637–4.689 s and 4.656–4.668 s, respectively.
- Warm turbo runs took 4.578–4.589 s with the compact check and 4.594–4.634 s with the control. The cold turbo windows overlapped. Each run presented 177 frames and generated zero JavaScript regions. The replay still runs below full speed at 4×.
- In an instrumented replay, cross-product helper calls fell from 576,914 to 2,634 cold and from 576,376 to 48 warm. These counts include calls made by the interpreter while code is still compiling.
- The production build, 1,176 unit tests and 12 serving tests passed. Ten PSP VFPU fixtures passed on both Wasm and the interpreter.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
