# Emit WebAssembly SIMD for VFPU vector operations

## Change

The shared worker dynarec now uses Wasm SIMD for aligned quad loads and stores, unprefixed quad moves, and triple and quad add, subtract, multiply and scale. Contiguous registers use a single vector load or store. The strided layout gathers or scatters the lanes while preserving the original operands until writeback. Compile-time and runtime prefix checks feed the existing scalar VFPU paths when needed. A validation probe selects scalar code on browsers without SIMD.

The SIMD arithmetic flushes subnormal operands and results with their signs, replaces NaNs with PSP bit patterns and preserves masked writes through the existing prefix path. A multiply that rounds to the lowest normal magnitude is retried through the exact scalar helper because the PSP can flush a result immediately below that boundary. The gather, scatter and arithmetic bytecodes follow the [WebAssembly SIMD opcode table](https://raw.githubusercontent.com/WebAssembly/simd/main/proposals/simd/BinarySIMD.md).

## Verification

The worker unit regression verifies emitted SIMD arithmetic and compares bit patterns and the VFPU source latch with the interpreter. It covers overlapping row and column views, an inherited destination mask, signed zeros, infinities, PSP NaNs and the pre-rounding multiply boundary.

The regression failed when the SIMD arithmetic emitter was disabled. The 64 focused Wasm unit tests passed with the feature probe forced off, with the SIMD-specific check skipped. The normal build also passed 1,112 unit tests, 12 web server checks and 15 selected PSP fixtures with each backend. Chrome launched the standard worker bundles with WebAssembly selected and restored the checkpoint at 4× without a page exception or an error dialog.

Alternated the scalar-only and SIMD emitters in Node on the MacBook using the same linked guest loop. Each timed sample executes 3.6 million quad VFPU instructions plus the loop control. Reported values are medians of ten warmed samples per layout.

| VFPU register layout | Scalar | SIMD |
| --- | ---: | ---: |
| Strided | 17.60 ms | 15.10 ms |
| Contiguous | 17.55 ms | 10.85 ms |
| Mixed | 17.30 ms | 12.70 ms |

In Chrome, repeated the same 455-vblank MediEvil Resurrection doorway replay at 4× from the WebAssembly setting using both compiled worker variants. With the speed cap off, the warm scalar runs reached 76.91–82.20 presented FPS and the warm SIMD runs 80.52–81.10 FPS. The ranges overlap. The replay verifies that the full browser path can execute the scene with no Wasm compilation failures. The loop benchmark isolates the arithmetic improvement.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
