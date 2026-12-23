# Fold simple VFPU lane selectors into the following worker instruction

## Problem

After [inlining conversions](2026-12-23-medievil-scaled-conversions.md), 45 presentations in the second room of Dan's Crypt made 270,678 quad add or subtract calls repeating T.w, 139,662 products repeating T.x and 82,521 moves repeating S.x. The lane selection was often encoded immediately before the operation.

## Change

Combine a pure VPFXT selector with its adjacent VADD, VSUB or VMUL, and a pure VPFXS selector with its adjacent VMOV. Resolve lane numbers at compile time. Keep both instruction charges, check the incoming prefix flag and preserve overlapping operands and VMOV's source latch. Explicit masks, out-of-range selectors, constants, negation and absolute value still use the helper. A branch to the consumer has its own block and sees the actual prefix state.

PPSSPP resolves prefixed inputs before checking overlap in Comp_VecDo3 (ee224a78aaec). Jpcsp applies selectors, constants and sign operations separately in VfpuState.java (00ac4d6daedd). Treating every prefix as a permutation would drop these other effects.

## Verification

- The regression initially counted eight explicit prefix calls. Now only the inherited mask and two invalid short-vector selectors need three calls in total. Checked an insufficient instruction budget, an in-place reversal and the following invalid unpack reading the reversed latch.
- Compared 256 generated blocks for each of eight inputs, with branch boundaries, short vectors, invalid selectors, source and destination masks and all four operations. JS and Wasm matched PC, vector registers, controls and source latch across 2,048 runs. A loop with 24 selector pairs per block and 30,000 executions took a median 44.71 ms via helpers and 3.26 ms folded over seven runs.
- Build passed. Each of the default, interpreter and Wasm runs passed 637 unit checks, 12 web checks and 33 VFPU PSP autotests.
- Chrome with both workers, 4× and xBRZ, held forward from slot 4 for 6.5 seconds. The cold run presented 266 frames. The warm run presented 287 in 7.098 seconds (40.4 FPS), up from 279 in 7.088 seconds (39.4 FPS) on 4f64d8d8. A 48-frame stationary trace recorded 1,807 products repeating T.x. The CPU profile now shows 49.9% waiting.

## Resolution and remaining cost

In the same isolated worker at the stationary camera I temporarily varied the internal scale in the order 4×, 2×, 2×, 4×, 1×, 1×, 4×. Allowed half a second after each switch and counted actual presentations over roughly two seconds per interval.

| Scale | Frames | Total seconds | FPS | Total time inside getImageData | Calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4× | 300 | 6.134 | 48.9 | 1,596 ms | 194 |
| 2× | 232 | 4.081 | 56.8 | 724 ms | 130 |
| 1× | 237 | 4.082 | 58.1 | 616 ms | 122 |

The readback time includes waiting for earlier rendering. These figures are for a stationary character, so they cannot substitute for gameplay timing. Restored and checked the 4× ratio. No user preference changed. MediEvil remains in slow.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
