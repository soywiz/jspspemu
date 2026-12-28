# Keep VFPU cross products and quaternion products inside Wasm

## Problem

The [Rotterdam firefight profile](2026-12-28-resistance-render-profile.md) sampled about 60–74 ms in each of the JavaScript VFPU cross and quaternion helpers. The surrounding guest code was already compiled to Wasm.

## Change

Emit unprefixed VCRSP.T and VQMUL.Q directly in shared-memory Wasm using double-precision products and accumulation followed by float32 rounding. Keep results in locals until every lane has passed the same finite, normal-result check used by the fast VFPU dot implementation. Prefixed inputs, cancellation, underflow and non-finite results use the existing calculation from untouched register values.

Quaternion products read all sources before writing the destination. Cross products compute Z, Y and X in that order. If a source overlaps a previously computed lane, the native path uses that lane rounded to float32. The PSP hardware fixture covers this write order. The PPSSPP and Jpcsp interpreter implementations load all cross operands before writing. [PSP overlap fixture](../../data/pspautotests-disabled/tests/cpu/vfpu/overlap_vcrsp.c) · [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L2141-L2190) · [Jpcsp VFPU](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3249-L3300)

## Verification

- Both new regressions fail on the baseline because the normal products call the JavaScript helper. They compare raw output and control registers with the interpreter, including overlap, denormal inputs, prefixes, zero, cancellation, underflow, non-finite operands and a return delay slot.
- In a headless 500,000-iteration loop with normal operands, cross products took 26.19–27.27 ms before and 2.54–2.69 ms after. Quaternion products took 69.84–72.27 ms before and 3.74–4.20 ms after. Raw results matched.
- Replayed 180 guest vblanks in Chrome at 4× with WebGPU and xBRZ textures. All runs presented 177 frames and generated zero JavaScript regions. Two warm normal replays took 4.644–4.646 s before and 4.585–4.626 s after. Two warm turbo replays took 4.602–4.616 s before and 4.588–4.600 s after. Cold playback intervals overlapped at 5.133–5.147 s before and 5.115–5.146 s after at normal speed. The longest cold interval varied from 181–186 ms before and 184–186 ms after.
- A separate warm replay counted 852,994 cross-product and 320,559 quaternion helper calls before the change. The new build called them 576,375 and 29,912 times, respectively. These counters include interpreter calls. Resistance remains below full speed at 4×.
- The production build, 1,173 unit tests and 12 serving tests passed. Ten PSP VFPU fixtures passed on both Wasm and the interpreter, including the raw overlap, NaN, signed-zero and prefix fixtures.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
