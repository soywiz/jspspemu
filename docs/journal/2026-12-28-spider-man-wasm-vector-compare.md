# Keep binary VFPU comparisons inside linked WebAssembly blocks

## Investigation

The [direct VFPU register paths](2026-12-28-spider-man-vfpu-registers.md) cut CPU time in the first Spider-Man 3 encounter. The worker still crossed into JavaScript for most VFPU comparisons. The frequent sequence compares a quad, executes VSYNC and reads the settled condition. Other sequences use the branch condition directly.

An experiment grouped adjacent full quad transforms with the same input. It made about 2.80 million paired calls over a replay and its lead-in. Reducing the number of WebAssembly imports did not improve the scene. The median for 126 guest vblanks rose from 4,080 ms to 4,579 ms with the paired import and to 4,487 ms when also sharing the vector operand. The captures matched. The paired implementation was discarded.

## Change

The linked worker now emits six binary VFPU comparisons as WebAssembly operations when prefixes are clear. It reuses the existing subnormal handling and updates only the affected lane bits and the any/all bits. Branches and linked consumers can read the result immediately. Two transient words retain the last compare's PC and old condition so an adjacent control-register read can still see the previous value.

The worker publishes the pending comparison before a JavaScript comparison, control-register read or conditional move, and on return from the linked dispatcher. Active prefixes and other conditions use the existing helper. PPSSPP and Jpcsp also preserve the condition bits outside the current comparison width. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1845-L1900) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1880-L1963)

## Verification

- The first prototype replayed the same 126 vblanks at 4× from European slot 1. One control window with six fewer GE enqueues was excluded. The matched median moved from 3,996 ms to 3,788 ms, with identical captures.
- Alternated eight more replays using the built worker, reversing the lead order. Excluded one candidate window with three fewer GE enqueues. The matched median went from 4,062 ms to 3,938 ms, a 3.2% throughput improvement. The matched captures were byte-identical. Spider-Man 3 still runs below nominal speed in this scene.
- The new dispatch assertions failed before the change because the binary comparisons still called the JavaScript helper. Regressions cover the immediately following control read, a prefixed comparison, a comparison in a return delay slot, and a conditional move that observes the result through its prefixed helper. The build, 891 unit tests and 12 serving tests passed.
- All 33 PSP VFPU fixtures passed on each of Wasm, JavaScript and the interpreter. The Wasm run used `npm test -- --wasm` with the VFPU fixtures selected. The integration bundles were isolated from the earlier full interpreter run.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
