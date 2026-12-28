# Compile VFPU comparisons that write vector registers

## Problem

Warm Wasm blocks dispatched VSLT to the shared VFPU helper. VSGE and VSCMP ended the compiled block and ran in the interpreter. All three are usable in vector-heavy code with consecutive compare and arithmetic instructions.

## Change

Compile the three operations in both Wasm memory layouts. VSLT and VSGE compare flushed floating-point lanes and use SIMD on three- and four-lane vectors with default source prefixes and unmasked destinations. VSCMP compares the signed VFPU ordering keys, which also handle infinities and the sign and payload of NaNs. Emit constant, swizzled, saturated and masked lanes when the adjacent prefix instructions are known. Finish all reads before writing overlapping destinations. Prefixes inherited at runtime retain the shared VFPU helper. [PPSSPP comparison implementation](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L1946) · [Jpcsp comparison implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1983)

## Verification

- The new regression first failed because the unprefixed vector comparison still called the Wasm host helper. It now verifies all four vector sizes with and without a cache, overlapping register layouts, signed NaNs, denormals, invalid swizzles, masks, and inherited prefixes.
- The production build and 1,241 unit checks passed. The sandbox prevented the server fixture from binding its loopback port. A run with loopback access passed all 12 server checks. The integration runner takes exact PSP fixture names. Expanding the VFPU fixtures into 33 explicit selectors replaced the failed directory-wide invocation.
- All 33 VFPU fixtures passed on both Wasm and the interpreter, including the PSP captures for vector operations and prefix consumption.
- In the Node benchmark, each warmed sample performed 540,000 quad comparisons. VSLT went from 27.63–27.83 ms to 1.32–1.34 ms, VSGE from 30.12–30.55 ms to 1.36–1.47 ms and VSCMP from 30.23–30.74 ms to 2.67–2.73 ms. These are medians from alternating builds on the same host after warming up each build. Both produced the same register values and compiled zero JavaScript regions. A separate instrumented pass counted 540,000 comparison helper calls per operation in the original build and zero with compiled comparisons.
- Chrome replayed [the same Driver 76 segment](2026-12-29-driver-76-ge-profile.md) in turbo with the corresponding compiler worker for each build. The warm controls took 5.290–5.421 s and the change took 5.341–5.362 s for 297 presents. Cold controls took 5.910–6.003 s and the change took 5.958–6.040 s. The intervals overlap. There were no runtime dialogs and neither build compiled JavaScript regions. Driver 76 remains in `5. slow`.
- The earlier full Wasm run on `f7278cfe` passed 814 of 816 PSP cases. The terminated-thread fixture passed on retry. The mono ATRAC decode in the scheduling fixture still reported a 50–90% share for the lower-priority thread when rerun alone. The hardware capture expects more than 90%. The same timing difference predates the load-linked and store-conditional change. [Earlier timing evidence](2026-12-28-wasm-vfpu-compare-prefixes.md)

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
