# Keep COP0 clock transfers in compiled Wasm

## Problem

Wasm stopped compiling when it reached a move to or from the Allegrex Count or Compare register. A loop with a Count read at its entry ran through the interpreter. These transfers observe the guest clock at their own instruction, including when a branch executes them in its delay slot. [Existing clock model](2026-12-29-hle-cpu-clock-counter.md)

PPSSPP's loader-oriented interpreter uses CoreTiming for Count. Jpcsp uses its emulator clock for Count and shadows Compare. The clock model established in JSPspEmu already handles guest writes and counts at the configured CPU frequency, so the change reuses those operations. [PPSSPP COP0 implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/Interpreter.cpp#L788) · [Jpcsp COP0 implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/Allegrex/Instructions.java#L5760)

## Change

Emit a call to the existing CPU clock at the transfer's position in the Wasm block. Calculate that position from the remaining budget carried across linked blocks and the instruction's offset in the current block. The dispatcher accounts for the remaining cycles when it returns to the scheduler or hands off a system call. An annulled delay slot skips the clock transfer along with the rest of the slot.

## Verification

- The new tests failed on the previous build when a compiled dispatch reached an unsupported Count transfer. Shared and headless Wasm now match the interpreter for Count and Compare reads and writes, linked blocks, taken and annulled delay slots, and guest cycles. The timer test reaches the guest deadline once, at the end of the expected batch. The syscall test checks the remaining cycle charge after a Count read.
- In headless Node 25.8, a loop reading Count 250,000 times measured about 13 ms on the previous explicit Wasm path and 3 ms with the clock call inside the compiled block. Both reported the same counter values and generated zero JavaScript regions. A trial that returned from the Wasm dispatcher on each transfer took about 15 ms and was discarded. Substituting an integer addition for the clock read took about 0.56 ms in both the previous and final builds.
- The production build, 1,357 unit tests and 12 serving tests passed. Fifteen PSP fixtures passed on each of Wasm and the interpreter, including COP0 ERET, branch delay slots, cached memory, VFPU branches, interrupts, CPU frequency and virtual timers.
- Unit tests launched from a bundle outside the workspace could not resolve the dynamic TLS package import. The same suite passed after placing the bundle under the project's build directory.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
