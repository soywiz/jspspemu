# Keep vertex conversion and quaternion operations in linked CPU blocks

## Problem

The worker's default Fast JavaScript backend can chain compiled Wasm blocks, but unsupported instructions return to the dispatcher. In Dan's Crypt, tracing counted about 121,000 such returns per second. They included 48,700 at VPFXS and 13,800 at VF2IZ.

## Investigation and change

Added VPFXS, VPFXD, VF2IZ, VCST, VNEG, VQMUL and CVT.W.S to the worker emitter. The vector instructions call the same CpuState operations as the existing CPU paths. The interpreter and worker share a constant load that fills scratch lanes and honors the destination prefix. The scalar conversion uses FCR31 rounding and exception handling. Checked prefix handling, NaNs, clamping and quaternion operand order in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/InterpreterVFPU.cpp) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java).

- Keeping just the new prefix and VF2IZ operations in the block reduced returns to roughly 74,000/s. The complete change reduced them to about 40,000/s. Timed runs below used separate builds without those instruction counters.
- A graphics experiment ignored changes to UV scales and offsets between adjacent strips to estimate batching headroom. It produced incorrect texture placement and only reached 29 FPS. Dropped it. Copying unprefixed VMOV operands directly through the source latch measured 26.33 FPS and was also discarded.
- Save slots are specific to a CPU backend. A read-only test build switched to the experimental Wasm loop compiler after restoring the JS slot, initialized its register memory and invalidated compiled code. That measured 21.44 FPS. It tests the loop compiler in isolation and does not establish a cold-boot comparison or cross-backend save compatibility. The production builds retain separate slots.

## Verification

- A new test initially failed because the block could not execute. It now matches the JS dynarec across all vector lanes, prefix registers, PC, FCR31 and the scalar result in a return delay slot. It exercises a reversed source, masks, a NaN, clamping and an overlapping quaternion product.
- Same 2× isolated slot 4 as the [small target test](2026-12-19-medievil-small-targets.md), guest seconds 641–647, no input. Presentations rose from 26.64 to 27.95 FPS and emulated speed rose from 44.4% to 46.6%. Presentations 10, 32, 55, 155 and 270 matched pixel for pixel.
- Build, server checks, 316 unit tests and all 41 FPU/VFPU cases passed on the default backend, interpreter and Wasm runs. The first Wasm invocation stopped in the MPEG unit test on a host idle timer before reaching the CPU cases. Repeating the same invocation passed. The MPEG test calls the serializer directly and needs a separate fix.

## Remaining risk

The uninstrumented build restored slot 4, crossed the doorway and jumped in the next room at 25–26 FPS. The game remains in the slow folder. A real depth read still waits for the GE about every other frame. These measurements cover the crypt, not later levels or combat.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
