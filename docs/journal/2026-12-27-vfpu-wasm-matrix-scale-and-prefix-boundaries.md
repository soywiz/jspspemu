# Emit VFPU matrix scaling in worker blocks

## Problem

The JavaScript VFPU matrix scaling path used reusable storage, but encountering `vmscl` still ended a worker WebAssembly block. A second limitation split an adjacent VFPU prefix from its consumer at the nominal 64-instruction boundary, even when both were present in the decoded region.

## Change

The worker compiler emits native multiplication and the PSP result conversion for `vmscl` when prefixes are clear or an adjacent source prefix can be folded. It preserves denormal inputs, emits the emulator's canonical NaN result and reads every operand before writing any overlapping destination. A swizzle-only T prefix can be folded because this opcode broadcasts the scalar. Inherited masks and unsupported modifiers use the ordinary helper. A compilable adjacent prefix and consumer can extend the worker block past its nominal budget. The complete sequence still charges its actual instruction count. Branch targets and the JavaScript region limit are unchanged.

## Verification

- Both new worker tests failed before the patch. They cover transposed overlapping registers, an inherited destination mask, known swizzles, encoding a delay-slot scale and a prefix at instruction 64. A 64-cycle budget cannot start the fused 65-instruction block. With 65 cycles the complete block executes and consumes the prefix.
- The production build, 668 unit checks and 12 serving checks passed. PSP matrix, prefixes, prefix consumption and branch prefix fixtures passed under the JavaScript dynarec, interpreter and experimental WebAssembly backend.
- Three 4× first-street replays in Shattered Memories measured 49.0–49.8 FPS with xBRZ. The earlier helper-based runs reached about 49.5 FPS. The change eliminates a compiler exit, with no established game-wide FPS gain from this step.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
