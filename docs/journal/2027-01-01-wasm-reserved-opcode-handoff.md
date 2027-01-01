# Deliver reserved-instruction exceptions from compiled Wasm

## Reproduction

A guest reserved instruction reached its ExceptionMan handler when the CPU executed the fault through the interpreter. An installed Wasm region stopped before the same word. In a branch delay slot this could leave the entire branch uncompiled. The existing end-to-end exception test accepted the fallback because the final guest result was the same. A direct Wasm dispatch check failed on the old build, with the PC still at the faulting word instead of the handler's executable entry.

The PSP defines reserved-instruction cause 10 in ExceptionMan. PPSSPP dispatches illegal instructions separately from Media Engine-only operations such as HALT on the secondary processor. Jpcsp also keeps VME register operations separate from the main processor. This change uses the existing reserved-instruction decoder result. [uOFW exception causes](https://github.com/uofw/uofw/blob/master/include/exceptionman.h) · [PPSSPP interpreter at v2.0.2](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp) · [Jpcsp instruction definitions](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/Instructions.java)

## Change

Record the original guest word, fault PC and delay-slot status in the Wasm handoff. After publishing the registers from that block, the dispatcher invokes the same ExceptionMan entry as the interpreter. It charges completed instructions before the exception. An unhandled fault exits at its original PC and does not charge the faulting instruction. An annulled branch-likely slot executes no handoff.

## Verification

The HLE regression requires compiled Wasm to enter the guest handler directly for an ordinary fault, a region starting at the fault, and taken and untaken branches. It checks EPC, Cause.BD, saved registers, ERET, the annulled slot, and zero JavaScript dynarec compilations. The CPU-level regression checks the original instruction, fault PC, next PC, and charged cycles for an unhandled fault in both placements. The HLE handler starts eight bytes after the registration address, which holds the PSP handler header.

The full unit run passed 1,825 tests and 15 server checks. The final change preserved unrelated fetch and comparison state on an unhandled fault. That revision passed all 200 focused CPU and ExceptionMan tests, the production build, and the same six PSP integration fixtures on both Wasm and the interpreter. The fixtures cover ordinary and nested delay slots, branch links, ERET, and scalar FPU and VFPU branch hazards.

Headless WebKit streamed a local WipEout Pure CHD and restored the Vineta K race at VBlank 5,653 with 4× WebGPU and the separate compiler and GE workers. Both 300-vblank runs presented 299 frames and recorded zero JavaScript dynarec compilations and zero Wasm failures. This verifies continued gameplay on the new build. The local integration suite was also running, so the 56.6 FPS repeat is unsuitable as a controlled performance comparison.

## Remaining scope

This covers CPU words that the shared decoder identifies as reserved. The documented media-engine and debugger instructions have separate requirements. No hardware run for those instructions was part of this test.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
