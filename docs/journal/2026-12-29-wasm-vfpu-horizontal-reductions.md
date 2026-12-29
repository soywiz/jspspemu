# Compile VFAD and VAVG reductions in fast Wasm mode

## Problem

VFAD and VAVG stayed within linked Wasm regions but called back into the CPU runtime for each reduction. VFAD was hot in an [earlier Silent Hill Origins profile](2026-12-20-origins-vfpu-compare-sum.md).

## Change

Emit the four-lane weighted sum directly in Wasm when fast VFPU mode can use the coherent RAM backend. Reuse the dot-product result check and accumulate left to right with the PSP's single-precision prefix constants. Apply known adjacent source swizzles, constant weights, sign changes and destination modifiers. Leave operands intact until the reduction completes so an overlapping destination is safe. Exceptional results and inherited prefixes use the existing VFPU routine. Accurate mode keeps the integer alignment, truncation and rounding used for PSP dot products. [PPSSPP reductions](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L1476-L1528) · [Jpcsp reductions](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2560-L2605)

## Verification

- The new regression first failed on a host call during an ordinary VFAD. A follow-up test expectation was corrected after the interpreter showed that the absolute bit selects one third for the forced swizzle. The regression now checks ordinary reductions, inherited and adjacent prefixes, padded lanes, overlapping destinations, masks, saturation, NaNs, signed zero, subnormals and cancellation.
- The production build, 1,242 unit tests, 12 serving tests and all seven selected PSP VFPU cases passed. In an additional comparison with fast VFPU and coherent RAM forced, the same three PSP cases passed on both revisions. The `vector` capture had the same rounding differences on both revisions. The accurate-mode fixture passed.
- The complete `npm test -- --wasm` run on `e33677bd` passed all 816 integration cases.
- Alternating Node benchmarks of 540,000 warmed quad reductions gave median VFAD times of 12.69 ms before and 0.80–0.82 ms after. VAVG went from 31.67–31.81 ms to 0.91–0.92 ms. The two builds produced the same register values. A separate count found one host call per reduction before the change and zero afterward, with zero JavaScript regions compiled in either build.
- In the 4× Driver 76 replay, both builds presented 297 frames per run. Warm turbo controls took 5.375–5.462 s and the change took 5.389–5.396 s. The warm p95 interval between guest vblanks was 21.24–21.54 ms in the controls and 21.19–21.49 ms with the change. Cold controls took 6.008–6.090 s and the change took 5.988–6.056 s. Each cold run included one interval near 300 ms during restoration. These replays show similar frame pacing. Neither build compiled JavaScript CPU regions or opened a runtime dialog. [Replay setup](2026-12-29-driver-76-ge-profile.md)

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
