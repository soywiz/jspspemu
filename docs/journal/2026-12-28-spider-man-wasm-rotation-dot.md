# Keep rotations and prefixed dot products in linked Wasm blocks

## Investigation

In a 51-vblank replay of the Spider-Man 3 encounter, 215,221 of 263,418 returns to the JavaScript dispatcher landed on `sceKernelCpuSuspendIntr` or `sceKernelCpuResumeIntr` import stubs. A return-stub experiment let the Wasm dispatcher identify the syscall, commit the guest state, and then call the same HLE handler. Its tests covered timer yields and syscall clobbers, and all eight 4× replay captures matched. Median replay time went from 3,398 to 3,433 ms. The experiment was discarded.

A separate probe increased the dispatcher budget ceiling from 2,048 to 8,192 or 32,768 instructions while preserving the nearest guest deadline. One window had a different number of enqueues. The matched runs were too close to justify widening the host polling interval for this change.

The next frequently observed fallback began at a `VROT` instruction, with 20,917 dispatches in the same 51-vblank trace and multiple dot products immediately afterward. A separate import trace counted 319,153 `VDOT` calls. Source absolute values, negated operands and forced constants were common.

## Change

The Wasm compiler keeps a block linked across `VROT` by calling the existing rotation helper. That helper retains the angle, overlapping output, cosine placement and prefix semantics. For a `VDOT` with known prefixes, the emitter applies the recorded source and target modifiers and includes any active terms beyond the nominal width. It keeps the existing ordered double-precision accumulation and retries exceptional results through the native helper. Inherited prefixes and destination saturation still follow the existing guarded path.

PPSSPP applies both prefixes to all four lanes before computing `VDOT`, even when fewer lanes are read from registers. Jpcsp also loads the vector operands through its prefix machinery, but passes the declared width to its dot helper. The local PSP tests and the existing jspspemu helper define the behavior preserved by the new emitter. [PPSSPP VFPU interpreter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/MIPS/InterpreterVFPU.cpp#L1198-L1221) · [Jpcsp VFPU state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/VfpuState.java#L1559-L1570)

## Verification

- The new worker regressions failed before the change and passed afterward. They cover a prefixed rotation with overlapping registers, signed and absolute dot inputs, fourth-lane constants in a triple-width dot, and an inherited destination write mask. An existing regression still retries a non-finite dot through the helper.
- Two Chromium WebGPU comparisons at 4× used opposite launch orders. Each launch replayed slot 1 twice, timing 126 guest vblanks across the same attack input. All 16 windows had 378 enqueues and 156 presentations including lead-in. All captures were byte-identical. Median replay time fell from 3,395 to 3,288 ms, a 3.2% throughput gain. The second replay of each launch went from 3,257 to 3,177 ms, a 2.5% gain. This encounter still runs below the original speed at 4×.
- A separate 51-vblank trace reduced JavaScript dispatcher fallbacks from 263,418 to 242,411. Both windows issued 153 GE enqueues. The hot `VROT` entry no longer appeared among the most frequent fallbacks.
- The web build, 922 unit tests and 12 serving tests passed. All 33 selected PSP VFPU fixtures passed on each of JavaScript, the interpreter and Wasm. After incorporating the concurrent HLE changes, the build and all 928 unit and 12 serving tests passed. Chromium loaded the original slot 1 snapshot and resumed the scene.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
