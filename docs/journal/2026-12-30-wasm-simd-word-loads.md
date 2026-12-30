# Load consecutive Wasm registers with SIMD

## Problem

The shared-memory Wasm backend already checks the bounds of a run of word accesses once. It still emits a separate memory load and register write for each word. Consecutive `LW` or `LWC1` operations can transfer four adjacent words to four adjacent guest registers in one SIMD load and one SIMD store.

## Change

Use the vector transfer inside the existing RAM and scratchpad guard when the four instructions have consecutive source displacements and consecutive destinations. Keep the aligned guest address and copy raw bits, including FPU NaNs and signed zero. Integer register zero and sequences that replace their base before the final load stay on the word path. The guarded branch, guest cycle accounting and per-word bus fallback retain their existing behavior.

## Verification

- The new regression failed on the baseline because the SIMD module was larger than the scalar module. It passes with a smaller SIMD module and checks raw FPU values, integer loads through an uncached alias, address rounding, replacement of the integer base register on the fourth load, the return PC and the guest cycle budget. All 168 focused Wasm unit tests and the web build passed.
- All 1,546 unit tests and 14 local server and player tests passed. The five selected PSP load/store, LL/SC, FPU, NaN and rounding fixtures passed on both Wasm and the interpreter.
- In a headless WebKit worker with shared Wasm memory, each timed sample ran about 81.9 million guest instructions in a loop containing adjacent integer and FPU loads. Three independent workers per variant each took the median of five warm samples. The control medians were 46.38–46.96 ms. With SIMD they were 24.48–24.56 ms. The guest registers and PC matched on every sample. The Node version of the same benchmark showed a smaller speedup.
- At 1× in the Attica combat replay with FSR, FXAA and frame generation disabled, two repeated 600-vblank controls reached 48.86 and 58.64 FPS. The two candidate repeats reached 56.82 and 57.65 FPS. The first-pass readings also overlapped. All runs reported zero Wasm failures or JavaScript dynarec compilations. The measured improvement is specific to the load pattern, and sustained 60 FPS in the game remains open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
