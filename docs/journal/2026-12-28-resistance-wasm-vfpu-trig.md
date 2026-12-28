# Keep VFPU sine and cosine inside Wasm

## Problem

The Wasm backend used a JavaScript transfer for VSIN and VCOS in the Resistance: Retribution firefight in Rotterdam. VNSIN was missing from the block emitter and could force the dispatcher to interpret the remainder of a region.

## Change

Use the existing PSP sine table directly from the shared and headless Wasm dispatchers. Match the fixed-point angle reduction, quadrant sign, signed zero, PSP NaN and table interpolation. Read all operands before writing an overlapping destination. Copy the table into host scratch space outside guest RAM and snapshots. Preserve the existing CPU helper when a prefix is active or the allocation lacks table space. PPSSPP also performs the reduction on the input word. Jpcsp uses the host trigonometric functions for general angles. [PPSSPP angle reduction](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/MIPSVFPUUtils.cpp#L1875-L1900) · [Jpcsp sine and cosine](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2132-L2170)

## Verification

- Two regressions compare exact register words in headless memory and in shared memory through the compiler-worker implementation. They cover all 128 segments, every finite exponent field, signed zero, infinities, NaNs, a destination mask, a source prefix and an aliased VNSIN in the return delay slot. They fail on the preceding build when VSIN calls the host helper. The focused run passes all 93 tests, including the reciprocal and square-root regressions.
- A Node loop with one million scalar instructions produced identical words across builds. The median of five measured loops dropped from 33.50 to 7.23 ms for VSIN and from 49.82 to 7.29 ms for VCOS in shared memory. The headless medians dropped from 46.28 to 7.21 ms and from 48.96 to 7.11 ms.
- Replayed 180 vblanks from Rotterdam slot 4 in alternating Chrome runs at 4× with WebGPU and xBRZ textures. Normal pacing produced 177 presentations in 4.494–4.712 s cold and 3.884–3.961 s warm before the change. The new times were 4.508–4.575 s cold and 3.839–3.936 s warm. The longest cold interval ranged from 185–200 ms before and 190–218 ms afterward. The single turbo comparison took 4.570 s cold and 3.917 s warm before, and 4.599 s cold and 3.862 s warm after. No generated JavaScript regions, page exceptions or error dialogs were recorded. The ranges leave the full-scene gain and cold-stall impact uncertain. The scene remains below full speed.
- In an instrumented cold run, JavaScript sine and cosine calls fell from 367,132 to 992. Both builds returned the same 2,146 guest VRAM halfwords on the same vblanks in the same order. Their physical read addresses varied for 289 samples on the rotating buffers.
- Wasm and the interpreter passed the nine PSP fixtures for exact VFPU operations, NaN generation, signed zero, prefix saturation and consumption, vector operations, special operations, VROT and FCR31. The integrated production build, all 1,197 unit tests and 12 serving tests passed. The Sprite Sample rendered in Chrome with the CPU, GE and Wasm compiler workers from the same build.
- The full Wasm run passed 814 of 815 integration cases, including the standalone WebGPU suites. The previously observed mono ATRAC timing difference recurred in `threads/scheduling/callcosts`. Its decode succeeded in roughly 700 µs and the lower-priority thread received 50–90% of the interval. The PSP capture expects more than 90%. The same Wasm bundle passed the case when rerun in isolation.

## Investigation notes

- The first implementation used an automatically numbered enum expression for the Wasm import index. The development bundler left the second member undefined. The regression detected that as a wrong result. The emitter now uses explicit constants derived from the first import index.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
