# Keep round-to-nearest scalar arithmetic and exception flags in Wasm

## Problem

Driver 76's driving checkpoint uses scalar COP1 arithmetic with flush-to-zero enabled and round-to-nearest. A separate instrumented 300-vblank replay counted approximately 12.46 million JavaScript helper calls from Wasm for ADD.S, SUB.S, MUL.S and DIV.S. The GE list status wait remained the largest item in the sampled CPU worker profile.

## Change

Compile one scalar arithmetic helper with the Wasm dispatcher. It handles round-to-nearest results in the normal finite range and exact signed zeros. It updates the per-instruction cause and preserves the FCR31 sticky flags, with the inexact enable controlling whether a new sticky flag is set. The normal calculation promotes each input to binary64 to determine inexactness. Addition and subtraction also detect a small operand lost during promotion arithmetic. Division checks the rounded result by multiplying it back by its denominator.

The existing host path handles directed rounding, nonzero subnormal results, overflow, NaNs and division by zero. Scalar conversions and the host arithmetic path exchange their flags with the Wasm scratch state before and after each helper. The dispatcher publishes the flags before executing a syscall or returning to the interpreter. The fast FPU mode retains its direct f32 instructions.

The PSP fixture results and the existing bit-exact local interpreter govern this change. PPSSPP specifically tracks division-by-zero cause and sticky state, while Jpcsp logs unsupported flush-to-zero changes in CTC1. [PPSSPP scalar arithmetic](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L1285) · [Jpcsp FPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L228)

## Verification

The new unit regression fails on the previous host call count. It compares raw register bits and FCR31 for exact and inexact operations, masked and enabled inexact flags, a discarded tiny operand, cancellation, negative zero and division by negative infinity. A mixed block checks that the flags survive a host divide-by-zero result and a conversion before a native operation in a delay slot.

An isolated Node benchmark ran roughly 3.6 million scalar arithmetic instructions per sample. The previous helper path took 49–54 ms after warmup, and the final Wasm implementation took about 20 ms. Both produced identical destination words and FCR31.

The normal-result-only prototype still made roughly 4.8 million scalar arithmetic calls to JavaScript on the driving replay. With exact zeros handled in Wasm, the same route made 56 calls. It presented 297 frames, advanced 300 guest vblanks and generated zero JavaScript regions.

The final alternating 4× replay measured 6.081–6.205 s warm versus 6.063–7.907 s in the controls. Turbo measured 6.021–6.122 s versus 6.393–8.051 s. A full PSP test run was active in the background. Warm controls varied enough that these timings establish the reduction in host calls more strongly than the change in overall speed. The longest cold interval was 337–414 ms with the final code and 333–334 ms in the two controls. The title remains in `5. slow`.

The production build passed, along with 1,211 unit tests and 12 serving tests. Seven PSP FPU fixtures passed on both Wasm and the interpreter, including denormals, NaNs, control flags, rounding modes and branch hazards.

The published revision `faf16ad7` passed 1,214 unit tests and 12 serving tests. The full Wasm integration run passed 814 of 815. In `threads/scheduling/callcosts`, the second mono ATRAC decode completed at the expected time, while the lower-priority thread's measured share fell in the 50–90% bucket. The captured PSP expectation was over 90%. The same Wasm bundle passed the case on an isolated rerun. [Earlier occurrence](2026-12-28-resistance-wasm-vfpu-division.md)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
