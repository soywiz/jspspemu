# Elide Wasm data-cache prefetches in coherent RAM

## Problem

The Attica combat replay in Chains of Olympus still made about 21,000 host calls for PSP `CACHE 0x1e` in a warm 360-vblank trace at 4×. That operation fills a data-cache line. With coherent main RAM, the fill handler only computes the address and returns. PPSSPP also identifies the opcode as a fill or prefetch. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f4/Core/MIPS/Interpreter.cpp#L201)

## Change

Extend the shared Wasm emitter's coherent-RAM elision to the fill opcode. The instruction still consumes a guest cycle. The bus-backed Wasm path still fills a real data-cache line when cache emulation is active. Instruction-cache maintenance still reaches the CPU cache handler.

## Verification

- The expanded regression failed on the previous emitter because opcode `0x1e` called the host. The new emitter completed the same instructions and preserved the guest cycle count. With data-cache emulation enabled, the regression observed the addressed line become resident. All 164 focused Wasm unit tests and the web build passed.
- All 1,494 unit tests and 14 local server tests passed. Ten PSP captures covering instruction and data caches, VFPU prefixes, overlap and floating-point edge cases passed with both Wasm and the interpreter.
- The updated 4× combat trace recorded zero host calls for this opcode. The 1× build with FSR, FXAA and frame generation disabled delivered 595 images in 10.03 seconds at device scale factor 1 and 889 in 15.04 seconds at device scale factor 2 on repeated passes. That is 59.3 FPS and 59.1 FPS respectively. The two first passes averaged 55.6 and 56.9 FPS. This establishes the host-call reduction. The earlier uninstrumented measurements overlap the new results at 1×, so the trial does not attribute the whole throughput change to this opcode.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
