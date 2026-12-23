# Inline VFPU additions, subtractions and products after a prefix consumer

## Problem

After [inlining dots](2026-12-23-medievil-worker-vfpu-dots.md), a stationary 30-frame sample in the second crypt room still recorded 466,851 quad and 398,568 scalar unprefixed add or subtract calls. Four repeated VSCL instructions in the same routine also crossed from Wasm into JavaScript for each vector.

## Implementation

- Emit VADD, VSUB, VMUL and VSCL when the block already consumed all prefixes. Keep the existing arithmetic helpers for inherited prefixes and local prefix writes.
- Keep the destination addresses and intermediate results on the Wasm operand stack until all lanes have been read. This handles a row overwriting a column and a scale stored in the destination. PPSSPP checks overlap in Comp_VScl and prefixes in Comp_VecDo3 (ee224a78aaec). Jpcsp loads both inputs before writing in VfpuState.java (00ac4d6daedd).
- Preserve signed input zeroes and synthesize the PSP NaN, including the XOR of operand signs for products. Test for underflow on the f64 result. A plain f32 product of the minimum normal and the preceding float below 1 would round back up before the required flush.

## Verification and limits

- The regression initially saw eight calls. Now only the entry mask and the explicit destination mask require JavaScript. Checked aliasing, a scale in the return delay slot, signed zero, NaN and the underflow boundary.
- Compared 256 generated blocks across eight sets of input bits and prefixes. All 2,048 runs matched JS in PC, vector registers, control words and source latch.
- A mixed arithmetic loop of 30,000 blocks with 48 operations per block took a median 55.49 ms with helper calls and 6.68 ms inline across seven runs per version. Larger blocks cost more to compile, so game measurements remain important.
- Chrome with both workers, 4× and xBRZ. Moving from slot 4 for 6.5 seconds gave 248 presentations in 7.084 seconds cold and 264 in 7.094 seconds warm (37.2 FPS), up from 248 in 7.107 seconds warm. A separate 35-frame stationary count showed 96,069 quad and 27,258 scalar unprefixed add or subtract calls. The CPU worker still spent 41.7% of samples waiting. MediEvil remains in slow.
- Build passed. Each of the default, interpreter and Wasm runs passed 634 unit checks, 12 web checks and 33 VFPU PSP autotests.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
