# Compile partial VFPU quad transfers in Wasm

## Problem and change

`LVL.Q`, `LVR.Q`, `SVL.Q` and `SVR.Q` stopped Wasm blocks at the transfer or kept a branch with the transfer in its delay slot from compiling. The emitter now copies the selected 32-bit words directly between aligned shared main RAM and the VFPU lanes. Left and right variants address opposite ends of the same quad. The transfer preserves untouched lanes, raw floating-point bit patterns and pending prefixes. VRAM, misaligned addresses and memory configurations without direct shared RAM access use the existing CPU memory helpers from within the compiled block.

The lane selection agrees with the implementations in [PPSSPP's VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L243-L330) and [Jpcsp's VfpuState](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3436).

## Verification

- Both regression cases failed to execute the Wasm region before the fix. They now pass in shared and headless Wasm. They compare branch-delay-slot transfers against the interpreter at each word offset, with transposed VFPU registers, pending prefixes, raw NaN bits, an uncached RAM alias and VRAM or misaligned bus access.
- The web build passed. The unit suite passed 1,265 tests and the serving suite passed 12. Seven PSP integration fixtures passed with explicit Wasm and with the interpreter. They cover VFPU prefix loads, vectors, colors, conversions, load/store operations and branch delay slots.
- A Node run timed five warm samples of 200,000 loops that copied an unaligned quad using all four opcodes. Median time was 33.25 ms with the previous Wasm block runner and its interpreter fallback, and 1.67 ms with compiled transfers. Both produced the same four output words. The new block retired the loop without interpreter instructions. This isolates an aligned shared-RAM workload, with no measured claim about game frame rates or bus-transfer speed.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
