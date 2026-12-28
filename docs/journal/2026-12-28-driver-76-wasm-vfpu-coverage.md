# Compile Driver 76's hot VFPU instructions in Wasm

## Problem

Replayed slot 4 in Driver 76 (Europe, ULES00740) on the dedicated Wasm backend at 4×. The title still ran below full guest speed after warmup. Disabling xBRZ had little effect on the profiled route. A probe of the interpreter entry PCs found repeated uncompiled `viim`, `vmmov`, `vsat0` and `vocp` instructions. In one 300-vblank control the four opcodes accounted for 527,245 entries.

## Change

Emit VFPU immediates, matrix copies, both saturation ranges and complement in the Wasm compiler. The unprefixed worker paths execute directly in the module. Prefixed inputs use the established VFPU semantics via the Wasm helper imports. Matrix copies read every source before writing a destination. Saturation preserves NaN payloads, and `vsat0` turns negative zero into positive zero.

PPSSPP signs the immediate, preserves NaNs in saturation, and reads the whole source before applying matrix move prefixes. Jpcsp also keeps NaNs in saturation and computes complement as one minus the source. PSP fixtures and the local interpreter checks cover the observable register and prefix behavior. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/InterpreterVFPU.cpp) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java)

## Verification

- The new unit test fails on the previous emitter and passes with the fix. It compares register bits with the interpreter for aliased and distinct matrices, saturation, complement, signed and half-float immediates, and inherited prefixes.
- The instrumented 300-vblank route went from 6.05 to 5.64 seconds warm. The four measured opcodes disappeared from uncompiled interpreter entries. Both workers recorded zero generated JavaScript regions. Driver 76 still belongs in the slow tier.
- A SIMD trial for four-lane saturation and disjoint quad matrix moves took 5.55 seconds against 5.57 seconds for the scalar Wasm implementation on the same route. Cold times also overlapped. The final emitter uses the scalar Wasm operations.
- At normal speed, a separate pair of replays presented 294 frames in 5.98 seconds before and 5.38 seconds after warmup. The final frame checksum varied even between baseline runs, so this test establishes throughput rather than rendered pixel parity. The normal browser bundles also restored the driving checkpoint and responded to acceleration and steering at 4×.
- The production build, 1,142 unit checks, 12 isolated-server checks and seven PSP VFPU fixtures passed. The fixtures passed with both Wasm and the interpreter.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
