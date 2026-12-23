# Compile paired VFPU source prefixes and zero lanes

## Investigation

In the second room of Dan's Crypt, 47 presentations produced 46,962 calls for the S prefix 0x20e0. The game used it with the same T prefix to omit the Y term of a triple dot. Two other source masks, 0xb020 and 0xc004, each appeared 18,234 times before vector additions. The [earlier optimization](2026-12-23-medievil-compiled-vfpu-swizzles.md) handled a single selector with no constants.

## Change

The [fast worker emitter](../../src/core/cpu/cpu_wasm_blocks.ts) folds selectors and literal +0 in one or two consecutive prefixes before VADD, VSUB, VMUL and VDOT. The emitter retains the original operation for zero lanes, including multiplication by infinity. It evaluates all inputs before aliased writes and charges the entire sequence. A pending mask, a modified inactive dot lane, other constants, sign transforms and exceptional dots keep the existing helper behavior.

PPSSPP applies source prefixes in IRCompVFPU.cpp before emitting arithmetic. Jpcsp's VfpuState.transformVr distinguishes a zero literal from selecting source X. Replacing the whole product by zero would lose NaN behavior.

## Verification and limits

- The [worker test](../../test/cpu/cpu_wasmTest.ts) originally recorded 16 prefix writes over two runs. Six remain for the masked input and cancellation paths. Also verified overlapping writes, a modified fourth lane on a triple dot, infinity, a nonzero constant and insufficient instruction budget.
- A separate seeded comparison of 512 sequences and eight register sets each matched all 128 VFPU words in 4,096 executions. The first harness reached the 128-block automatic asynchronous flush before checking the generated code. Flushing every 64 blocks and requiring successful Wasm execution removed that race.
- Build and default, interpreted and Wasm runs each passed 640 unit tests, 12 server tests and all 33 enabled VFPU autotests.
- Chrome measured 208 calls for prefix 0x20e0 over 52 presentations after the change, about four per frame. The two add masks disappeared from that sample. Without the call counters, the 4× slot 4 route with 6.5 seconds of forward movement gave 36.7 and 40.7 FPS over seven seconds versus 35.6 and 38.7 in the [preceding build](2026-12-23-medievil-resident-stencil.md). The camera reached the next room and a subsequent stationary sample gave 48.2 FPS. Timing varies across starts and the game remains below full speed.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
