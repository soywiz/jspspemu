# Keep hot scalar conversions inside Wasm

## Problem

The Spider-Man 3 combat checkpoint still ran below real-time speed with 4× rendering, xBRZ textures and turbo. An instrumented replay counted 1,751,924 fixed-rounding and 509,555 integer-to-float transfers from compiled Wasm to JavaScript over 126 guest vblanks. The conversions outnumbered every other transfer class. [Earlier scalar rounding work](2026-12-29-wasm-fixed-scalar-rounding.md)

## Change

Emit the four fixed-rounding float-to-integer instructions directly in Wasm. Emit `CVT.W.S` and `CVT.S.W` in Wasm for round-to-nearest and use the scalar helper for the other FCR31 modes. Saturation preserves the PSP results for overflow and NaNs. Wasm and the scalar helpers share the current FCR31 cause, enable and sticky bits across linked blocks and control-register transfers. [PPSSPP scalar conversions](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L1204-L1209) · [Jpcsp scalar conversions](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/FpuState.java#L301-L315)

## Verification

- The new host-call assertions failed on the previous emitter and passed with native conversions. The tests compare the register result and FCR31 against the interpreter for ties, denormals, NaNs, signed limits, live control changes and a return delay slot.
- The production build, 1,252 unit tests and 12 serving tests passed. All eight scalar FPU hardware fixtures passed with both Wasm and the interpreter.
- On the local Node benchmark, five warmed samples of 500,000 guest loop iterations gave medians of 5.15 to 2.41 ms for `TRUNC.W.S`, 5.43 to 2.41 ms for `CVT.W.S` and 5.44 to 2.15 ms for `CVT.S.W`. FPR bits and FCR31 matched in each pair.
- Chrome replayed the same save and heavy-attack inputs in control, candidate, candidate and control order. Each window had 378 GE enqueues, 126 timed presentations, the same final canvas fingerprint and zero compiled JS regions. Native conversion transfers fell to zero. Warm windows took 2.53–2.74 s on the control and 2.63–2.83 s on the candidate. Cold windows took 2.75–2.88 s on the control and 2.70–2.92 s on the candidate. No sampled vblank interval exceeded 33.4 ms. This scene still needs work to sustain real-time speed. The remaining trace includes reads and writes to VRAM, VFPU prefix and dot-product transfers, and GE waiting.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
