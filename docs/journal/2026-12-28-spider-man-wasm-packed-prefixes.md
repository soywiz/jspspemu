# Keep prefixed VFPU moves and packed coordinates in Wasm

## Investigation

After the full quad transform optimization, the saved Spider-Man 3 encounter still advanced at about 56% of nominal speed at 4×. The CPU worker was blocked on 378 synchronous GE enqueues for about 739 ms of a 3,764 ms window. The CPU profile also showed repeated transitions from WebAssembly to JavaScript for VFPU work.

The import inventory recorded 14.94 million vector calls in the same 126-vblank sequence. A shorter 51-vblank sample with operand logging counted 849,169 `VMOV` calls, mostly constant or sign-modified swizzles, 600,519 unprefixed `VS2I.P` calls, and 588,426 `VI2F.Q` calls using the source swizzle `0xF9` and destination mask `0x800`. Instrumented timings served only to identify the work. The instrumentation delayed execution and was removed for the comparison.

## Change

The Wasm emitter folds known source modifiers and destination masks into `VMOV` and `VI2F`. A move still latches the transformed source of a masked lane. An invalid swizzle returns signed zero and preserves the previous latch. Unprefixed `VS2I.S` and `VS2I.P` latch the input words and expand the signed halfwords without leaving the Wasm block. Reading all inputs before storing preserves aliased registers. The existing helpers still handle active prefixes outside a folded sequence, destination saturation, and other unpack widths.

PPSSPP applies source modifiers to the input words before integer conversion and then applies the destination prefix. Jpcsp follows the same operation order and expands packed signed halfwords into the upper half of the two destination words. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L862-L881) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L2344-L2355)

## Verification

- Both dispatch regressions failed before the change and passed afterward. They cover in-place expansion, source negation and constants, signed zero, destination masks, ignored or inherited prefixes, and replay of the preserved source latch by a subsequent unpack.
- The first browser comparison did not launch the replacement worker. Reusing the normal worker response headers with the pinned baseline bundle restored the isolated worker environment and allowed both builds to run the same snapshot.
- Replayed 126 guest vblanks at 4× in Chromium with WebGPU from the European slot 1 snapshot, alternating baseline and candidate across four launches. Each launch replayed the same heavy attack input twice. All windows produced 378 GE enqueues and 156 frames including the lead-in. All eight captures were byte-identical.
- Median replay time fell from 3,597 to 3,259 ms, a 10.4% throughput gain. The second replay of each launch went from a 3,478 ms median to 3,155 ms, a 10.2% gain. The combat replay still advances the PSP clock at about two thirds of the original speed, so Spider-Man 3 remains in the slow category.
- A separate 51-vblank trace counted 1.94 million vector imports with the change, down from 6.00 million. The previously frequent `VMOV`, `VS2I` and `VI2F` imports did not occur in the new trace. Both windows issued 153 GE enqueues.
- The web build, 909 unit tests and 12 serving tests passed. All 33 selected PSP VFPU fixtures passed on each of JavaScript, interpreted and Wasm. After incorporating the concurrent PSP video codec update, the build, 911 unit tests and 12 serving tests passed again.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
