# Compile PSP integer multiply-accumulate instructions in Wasm

## Problem

The Wasm block compiler handled integer multiplication and division, but a write to HI or LO or an integer multiply-accumulate stopped the compiled block. The interpreter handled the remaining instructions. This was especially costly for a multiply-accumulate in a loop's branch delay slot, since the compiler must preserve that branch and its delay slot together.

## Change

Lower `mthi` and `mtlo` to individual scratch-register writes. Lower `madd`, `maddu`, `msub` and `msubu` to an `i64` load of the existing little-endian LO/HI pair, a signed or unsigned product, a wrapping add or subtract, and a write back to the pair. The emitter handles these instructions in delay slots through the existing branch path. PPSSPP and Jpcsp both accumulate the product into the complete 64-bit register pair. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L915-L958) · [Jpcsp MDU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/MduState.java#L158-L172)

## Verification

- The native test failed when dispatch could only interpret the sequence. It now executes both register moves and each accumulator instruction in a return delay slot. The cases check signed and unsigned operands, carry, borrow and wraparound using an independent integer result.
- In Node, a headless guest loop ran 500,000 iterations with `madd` in the body and `maddu` in the branch delay slot. Across ten warm runs per build in alternating order, the median fell from 53.93 ms to 2.93 ms. Both builds returned the exact same HI and LO bits and emitted zero JavaScript regions. This workload isolates the changed instructions.
- The production build, 1,150 unit tests, 12 serving tests and ten selected PSP fixtures passed. The fixtures passed with both Wasm and the interpreter. Chrome restored MediEvil and Driver 76 from their saves with the normal player bundles and separate compiler worker.

## MediEvil replay

Measured the published compiler-worker baseline at 4× with WebGPU in Chrome. The restored Dan's Crypt route presented 453 frames over 455 guest vblanks and averaged 59.76 FPS when warm. The restored Graveyard camera route presented 539 frames over 540 guest vblanks and averaged 59.88 FPS when warm. Uncapped warm rates were 91.02 and 122.44 presented FPS respectively. The longest observed cold vblank intervals were 158 and 237 ms. Both routes generated zero JavaScript regions. The DevTools session detached during a simultaneous CPU and GPU profile, so the timings come from a repeat without sampling. These two routes leave cold stutter and other areas open. MediEvil remains in the slow tier.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
