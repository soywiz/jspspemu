# Reuse VFPU conversion and normalization operands in Up

## Problem

After the dot product change, two of the remaining hot loops in Disney•Pixar Up (Spain) moved and packed vertex colors and normalized three-component vectors. Each iteration allocated JavaScript arrays for swizzled integers, conversions and conditional moves. A destination prefix for clamping also forced VSCL to rebuild both input vectors.

## Change and investigation

Read the inputs for VMOV, VCMOV, VI2F, VF2I and byte packing into existing scratch storage. Preserve the integer source latch for invalid swizzles and read all lanes before writing an overlapping destination. Scalar math operations with no source prefix still use the same bit-level math tables. VSCL and VMUL in fast mode now apply a destination-only prefix directly to the computed result.

I checked the arithmetic, saturation and conditional move rules against PPSSPP `InterpreterVFPU.cpp` at `cde820ca0632f70551369189e8f29146da5858c1` and Jpcsp `VfpuState.java` at `00ac4d6daedd89c0492093ae83fb0d3d819af414`. PPSSPP also applies the T prefix to the previous destination on a conditional move. A skipped lane can still change, so the implementation reads both vectors.

## Verification

- Two tests failed on temporary operand reads before implementation. They check signed and unsigned packing, aliased source and destination registers, conditional lanes, NaN conversion, padding, masks and saturation.
- In the same slot 5 field, guest seconds 274–283, the dot-only version measured 44.22 FPS. Changing conversions alone measured 45.55 FPS. Including normalization brought the sample to 46.83 FPS (78.13% emulation speed). The browser recorded frame timing with PC sampling disabled. A temporary JavaScript emitter inlined the four-component VHDP expression at every call. It reached 46.99 FPS. The difference did not justify the larger generated functions, so the emitter was discarded.
- The production build restored slot 5, followed Russell, jumped up the steps and reached the butterfly scene. The counter showed 32 FPS during startup, 43–55 FPS moving and 61 FPS in one sample of the dialogue.
- The build, 309 unit tests, server checks and 33 VFPU fixtures passed on each of JavaScript, the interpreter and WebAssembly.

## Remaining risk

Scratch values are private to synchronous instruction execution and must be consumed before another instruction can reuse them. The 3D tutorial still misses the 60 FPS target.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
