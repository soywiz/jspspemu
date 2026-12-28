# Keep a GE line strip separate from a following triangle fan

## Problem

The GE batches consecutive triangle fans by converting each fan to triangles with its own anchor. Line strips also carry the single-draw flag, so the lookahead could enable fan batching when a line strip was immediately followed by a fan. The strip's first three vertices then rendered as a filled triangle. Both PSP reference emulators read the primitive type of each PRIM command. [PPSSPP primitive submission](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Common/DrawEngineCommon.cpp#L1462) · [Jpcsp PRIM dispatch](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2474)

## Change

Read ahead for a fan batch only when the current PRIM is itself a complete triangle fan. A following pair of complete fans can still share a triangle batch, and a continuation takes its vertices from the last fan.

## Verification

- The mixed-topology regression produced two batches on the previous build. It now produces a line strip, the batched fans, and the final continuation. The test checks the primitive types and ordered vertex identities.
- The production build, 1,178 unit tests, and 12 serving tests passed. The five WebGPU PSP fixtures for lines, line strips, triangle strips, triangle fans, and primitive continuation passed with both Wasm and the interpreter.
- Chrome rendered the same unindexed GE list at 2× in both builds. The synthetic list draws a yellow strip followed by two blue fans. Pixel (142, 140) inside the old triangle changed from yellow to black. Pixel (359, 104) inside the first fan stayed blue.

![Before: triangle fill covers the intended yellow line strip](images/2026-12-28-ge-line-strip-before-fan/before.png)

![After: the yellow line strip and both blue fans are visible](images/2026-12-28-ge-line-strip-before-fan/after.png)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
