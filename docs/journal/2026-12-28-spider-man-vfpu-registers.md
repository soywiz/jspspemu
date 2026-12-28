# Compare VFPU registers directly and specialize full quad transforms

## Investigation

After the [GE matrix cursor change](2026-12-28-spider-man-matrix-cursors.md), the first Spider-Man 3 encounter still ran at roughly half speed at 4×. The CPU profile showed substantial work in VFPU comparisons and matrix products. Instrumenting European slot 1 for 51 guest vblanks counted 2.20 million comparisons and 1.98 million full four-component transforms. Quad less-or-equal and greater-than comparisons dominated the comparison calls. The probe includes calls from the JavaScript backend's linked WebAssembly blocks.

PPSSPP masks only the condition bits affected by a comparison and applies transform prefixes to the final dot product. Jpcsp completes all four dot products before saving the destination. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1845-L1900) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L3228-L3241)

## Change

In fast mode with clear prefixes, multi-lane comparisons read both operands from the register file and pass the combined mask to the existing condition writer. The write still preserves untouched condition bits and the one-instruction control-read delay. The existing prefixed and accurate paths handle their original cases.

Full quad transforms in fast mode compute four dot products in floating-point locals instead of routing through the generic matrix storage. All four results are evaluated before any destination store, so the destination can alias the matrix or input vector. Exceptional results retry through the existing PSP dot-product path with the original operands. Homogeneous transforms retain their implicit coordinate handling.

## Verification

- Both new regressions failed before the change. They check all comparison conditions on multi-lane inputs with exceptional float values, the condition read delay, and aliased quad transforms where the fourth result triggers a retry. The build, 883 unit tests and 12 serving tests passed.
- All 33 PSP VFPU fixtures passed on each of JavaScript, Wasm and the interpreter. This includes the matrix, prefix, exceptional value, overlap and branch hazard fixtures.
- Alternated 12 fixed 126-vblank replays in Chromium at 4×. Excluded one comparison-only window with six fewer GE enqueues. Prototype median replay times were 4,174 ms for the control, 3,990 ms for direct comparison, 4,121 ms for full quad transforms and 3,893 ms with both changes. Captures at the end of the matched windows were byte-identical.
- Alternated another eight replays with the built worker, including the original prefix cleanup in both new paths. All windows had 378 GE enqueues and byte-identical captures. Median replay time fell from 4,197 ms to 3,848 ms, or 9.1% higher throughput. Median synchronous GE wait moved from 696 ms to 688 ms. The guest still runs at about 55% of nominal speed in this scene, so Spider-Man 3 remains in the slow category.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
