# Keep packed geometry and VFPU branches in worker blocks

## Problem

Rendering the Vice City Stories streets repeatedly left compiled code for packed coordinates, transforms and vector comparisons. The first change covering adjacent compare/branch pairs still exited around 76,000 times per second at a VCMP followed by VNOP and MFVC.

## Change

The compiler keeps vector branches, control reads, CACHE and the common geometry operations linked. It mirrors vector branch flags while preserving the original PC for delayed MFVC reads. Fast mode expands signed pairs and scales integers without temporary allocations when no prefixes are active. All words are latched before overlapping writes. Compared unpacking with Jpcsp VfpuState and PPSSPP IRCompVFPU.

## Verification

The two new block tests failed before support was added. Both branch outcomes, skipped slots, in-place expansion and the control read delay now pass. Build, 289 unit tests and 27 focused PSP cases passed in normal and interpreted runs. Nine additional PSP cases passed with the Wasm backend.

Two warm 2× rides from slot 3 averaged 29.33 and 29.42 FPS at 99.38% and 99.81% guest speed. Cold execution still dropped to 26.14 FPS. The GE could wait nearly 20 ms for a FINISH reply, leaving less time for the next list. The timing runs covered a short route and included tracing overhead.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
