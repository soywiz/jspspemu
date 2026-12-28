# Keep VFPU division inside Wasm

## Problem

In the Rotterdam firefight in Resistance: Retribution, the Wasm backend dispatched about 423,000 unprefixed VDIV.S instructions to the JavaScript VFPU helper in a 180-vblank replay. Those calls resampled the prefix state and evaluated the division outside the generated block.

## Change

Emit VDIV directly for shared and headless Wasm memory. Reuse the VFPU arithmetic rounding and denormal path with F64 division and the XOR of the input signs for the PSP NaN encoding. Read both source vectors before writing the destination. The input and destination X prefixes affect the last component, and the emitter can apply those prefixes directly when their values are known within the block. The existing VFPU helper handles inherited dynamic prefixes. [PPSSPP VDIV and prefix handling](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp#L2092-L2132) · [PSP NaN fixture](../../data/pspautotests-disabled/tests/cpu/vfpu/nan_gen.expected) · [PSP prefix fixture](../../data/pspautotests-disabled/tests/cpu/vfpu/prefix_sat.c)

## Verification

- Both new regressions fail on the previous build when VDIV calls the host helper. They now pass in shared and headless Wasm memory. They compare all four vector sizes with the interpreter using an aliased divisor, a return delay slot, signed zero, NaN, underflow before float32 rounding, and the last component's prefix behavior.
- In an alternating Node benchmark using shared guest memory, the median for one million scalar divisions fell from 35.70 ms to 3.11 ms. With headless guest memory it fell from 44.38 ms to 3.05 ms. Quad timings fell from 81.96 ms to 6.90 ms on shared memory and from 61.62 ms to 6.93 ms on headless memory. Both builds produced identical result words.
- In Chrome at 4× with WebGPU and xBRZ textures, the same checkpoint and 180 guest vblanks took 4.936–4.963 s cold before and 4.695–4.842 s after. The warmed windows took 4.077–4.148 s before and 4.010–4.056 s after. All windows presented 177 frames and compiled zero JavaScript regions. The longest cold interval remained about 200 ms. The scene remains below full speed.
- A separate instrumented cold comparison counted 422,696 calls to the division helper before the change and 813 afterward. Both runs returned the same 2,146 guest VRAM halfwords in order at the same guest vblanks.
- The production build, all 1,180 unit tests and 12 serving tests passed. The six PSP fixtures for vector operations, prefixes, prefix saturation, prefix consumption, FCR31, and NaN generation passed with both Wasm and the interpreter. On a fresh local server the Sprite Sample rendered with the emulator, GE and Wasm compiler workers active. The older server served workers from different build dates and the compiler handshake selected local Wasm compilation there.
- The full Wasm run finished with one integration failure in `threads/scheduling/callcosts`. For the second mono ATRAC frame, the fixture expected the lower-priority thread to receive over 90% of the CPU and measured 50–90%. The same case passed on an isolated rerun with the same build. The suite reported one failure overall.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
