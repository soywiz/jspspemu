# Emit conditional branch delay pairs in Wasm

## Problem

The Wasm backend emitted branches and jumps in the delay slots of unconditional jumps. An outer conditional branch followed by another transfer still went through the instruction interpreter. The hardware capture covers ordinary and likely integer, COP1 and VFPU branches in this position. [PSP hardware fixture](https://github.com/hrydgard/pspautotests/blob/52b1ebc5f686126a35d958743da328f6467fe367/tests/cpu/delayslot/branch.c)

## Change

Emit the outer conditional and its inner transfer as one Wasm block. A taken inner conditional can override the outer destination. A taken outer conditional keeps its target when the slot contains a jump, while applying the jump's link write. Sample the old link and register target before each instruction writes a link. Restore the architectural delay slot when the inner transfer leaves a third live instruction. The backend fetches that instruction at execution time and uses the existing interpreter boundary for an active delay slot. A likely branch can annul a jump's link while still performing the jump. Reuse the interpreter's live lookup for the annulled third word in an inner likely branch.

PPSSPP implements these cases in its interpreter and routes them there from its IR frontend. Jpcsp decodes and interprets the slot before advancing its saved next PC. The test expectations come from the PSP hardware capture and the matching jspspemu interpreter. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L74-L115) · [Jpcsp delay-slot execution](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Processor.java#L116-L124)

## Verification

- The new test failed on the previous build because the Wasm executor could not enter the block. The test now compares destinations, link values, live slot state and cycle charges with the interpreter for 648 cases across shared memory and the memory bus. It also checks that a cycle budget of one leaves the pair unexecuted.
- The production build, 1,540 unit tests and 14 local server tests passed. The targeted PSP hardware capture passed on both Wasm and the interpreter.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
