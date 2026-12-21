# Keep Allegrex bit operations and conditional links in the worker

## Problem

The first story fight in Hajime no Ippo Portable (ULJS00125) ran near 30 FPS once it started. The transition from the referee to the ring left a black screen for several extra seconds. Restoring slot 1 and counting 480 vblanks after a 740 ms settling delay took 13.110 s without the profiler. For ten consecutive half-second intervals only two or three vblanks went by.

## Investigation and change

A CPU profile showed frequent transitions through the register bridge during the pause. A separate 1.436 s probe counted 3,455,859 attempts to enter compiled blocks. The hottest stop was a MAX followed by a jump with MIN in its delay slot at `0x089af1fc`. Other hot stops included BITREV in a branch slot, ROTRV and BLTZAL. Improving the already [batched meshes](./2026-12-20-ippo-indexed-meshes.md) would not address these exits.

Emit signed selects, rotations and the same mask swaps used in BitUtils.bitrev32. Reserve the branch target local across a BITREV in the delay slot. For BLTZAL, BGEZAL and their likely variants, test the original operand before updating RA on both paths. Only an untaken likely branch annuls its slot. The worker uses these operations for any program. The shared immediate shift table also gives the loop compiler ROTR.

Checked [PPSSPP integer operations](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/Interpreter.cpp#L486), [conditional links](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/MIPS/Interpreter.cpp#L299), [Jpcsp GPR operations](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/GprState.java#L489), [Jpcsp branches](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/BcuState.java#L165) and the PSP branch_link_ra fixture.

## Verification and limits

Both new worker tests failed to enter compiled code before the change. They now cover aliasing, signed extrema, variable shifts modulo 32, the return target and all four link variants with RA as source. Build, 512 unit tests, two server checks and the same 55 CPU autotests in JavaScript, interpreted and Wasm modes passed.

The first 4× Chrome replay reached 480 vblanks in 8.239 s and the repeat took 7.746 s. Vblank counts can catch up in bursts. The repeat delivered 281 full audio callbacks on each of channels 10 and 11 over the last six seconds. A separate 1.420 s probe saw 139,483 block attempts and none of the previously dominant stops among the first six. The faster run covers different parts of the transition in that interval. Later story fights and other decompression routines have not been timed.

## Screenshots

Same slot 1, no input, 4× Chrome workers, eight seconds into sampling. The earlier build is still loading. The new build has reached the first round.

![Before, the transition to the first gym fight after eight seconds](./images/2026-12-21-linked-integer-unpacking/before.png)

![After, the transition to the first gym fight after eight seconds](./images/2026-12-21-linked-integer-unpacking/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
