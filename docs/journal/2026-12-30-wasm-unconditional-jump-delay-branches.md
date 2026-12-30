# Emit nested branches after unconditional jumps in Wasm

## Problem

A branch or jump in the delay slot of `J`, `JAL`, `JR` or `JALR` left the Wasm emitter without a block for that pair. The interpreter could run it. The PSP hardware capture shows that a taken inner transfer wins, an untaken inner branch uses the outer jump target, and an inner link always saves the outer target. [PSP hardware fixture](https://github.com/hrydgard/pspautotests/blob/52b1ebc5f686126a35d958743da328f6467fe367/tests/cpu/delayslot/branch.expected#L1-L21)

## Change

Emit the pair as two guest instructions. Read the register target before each jump's own link write. The inner instruction can observe the outer link, but samples its own condition before writing its own link register. Reuse the normal integer, COP1 and VFPU branch conditions. The interpreter path remains available for an outer conditional branch followed by another control transfer.

PPSSPP implements the same unconditional-jump delay behavior and explicitly cites the PSP branch fixture. The pinned Jpcsp processor interprets a delay instruction and then advances its next PC. The nested control-flow cases in this change follow the hardware capture. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L74-L107) · [Jpcsp processor](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Processor.java#L116-L124)

## Verification

- The new regression failed because the executor could not enter a compiled block. It now matches the interpreter's destination, link registers and cleared delay state on both shared memory and the memory bus, and checks that a cycle budget of one leaves the pair unexecuted. All 165 focused Wasm unit tests passed.
- The representative audit compiled 252 of the 258 decoded words in a `JR` delay slot, up from 224. Ordinary placements retained 252 of 258. That audit measures emission and validation of one representative per opcode. The six remaining names include Media Engine and debug instructions.
- The production build, 1,509 unit tests and 14 local server tests passed. The PSP nested-branch, VFPU-prefix and interrupt-control fixtures passed on both Wasm and the interpreter.
- The Attica fight replay ran in headless WebKit at 4× and 2× with zero Wasm failures or JavaScript dynarec compilations. [Replay timings](2026-12-30-attica-shader-and-wasm-scheduling.md)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
