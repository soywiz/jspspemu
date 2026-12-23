# Keep ordinary VFPU dot products in the worker's compiled blocks

## Problem

The second crypt room in MediEvil Resurrection produced 690,090 unprefixed quad dot calls and 239,649 triple dot calls in 27 presentations. Each returned to JavaScript for operand decoding and arithmetic. Even when the previous instruction had consumed the prefixes, the compiler still took that path.

## Change

The fast worker emits VDOT and VHDP after known prefix consumption. It clears subnormal inputs, accumulates products in order using f64 and rounds once on write. VHDP reads only T in the final lane. A biased exponent check routes zero, tiny and non-finite sums to the existing implementation with all inputs intact. Block entry and explicit prefixes still go through the helper. The grouped four-row transform remains independent.

PPSSPP's Comp_VDot and Comp_VHdp in Core/MIPS/IR/IRCompVFPU.cpp at ee224a78aaec guard unknown prefixes. Jpcsp's VfpuState.java at 00ac4d6daedd also forces the final homogeneous source lane to one. Using an f32 running sum here would lose the middle term of 2^24 + 1 − 2^24.

## Checks and limitations

- The new test initially counted nine scalar calls. It now counts five for masks, cancellation, a tiny result and NaN. The independent transform test previously expected scalar callbacks for the four aliased rows. The new path performs four ordered inline operations, checked against the row results 4, 11, 25 and 53 and the full reference state.
- Compared 256 generated blocks at eight input settings using all vector sizes, prefix writes and delay slots. PC, vector registers, control words and the source latch matched the JS dynarec in all 2,048 executions.
- Seven timed runs of 30,000 blocks containing 48 normal quad dots had medians of 30.61 ms with the helper and 4.99 ms with inline emission. This isolates the call cost.
- Chrome with both workers, 4× and xBRZ, held forward from slot 4 for 6.5 seconds and reached the next room. The warm run presented 248 frames in 7.107 seconds (34.9 FPS) versus 250 in 7.090 seconds (35.3 FPS) before. A separate 30-frame count showed 449,435 unprefixed quad and 24,850 triple calls remaining. The speed classification stays unchanged. Larger generated blocks and remaining dispatches still matter.
- Build passed. Each of the default, interpreter and Wasm runs passed 633 unit checks, 12 web checks and 33 VFPU PSP autotests.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
