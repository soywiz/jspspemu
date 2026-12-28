# Keep full quad transforms in linked Wasm blocks

## Problem

Spider-Man 3's saved combat sequence spends much of its CPU time on four-component VFPU transforms. The JavaScript backend already has a specialized fast `vtfm4.q` implementation. Linked WebAssembly blocks still had to call into that implementation for every transform.

## Change

The [Wasm block compiler](../../src/core/cpu/cpu_wasm_blocks.ts) emits a full unprefixed transform as four ordered double-precision dot products. It reuses the loaded vector across the four rows and checks every result before writing the destination. This preserves matrix and vector aliases and matches the JavaScript treatment of denormal inputs and exact zero. Inherited prefixes, homogeneous transforms and exceptional results use the existing helper. Accurate VFPU mode continues to use its existing execution path.

The first experiment also used SIMD when the matrix had contiguous output columns. Across the two prototype sequences, SIMD was within about two percent of the scalar path. The scalar implementation avoids the SIMD capability check and layout specialization and keeps the extra locals limited to blocks that emit a quad transform.

## Verification

- Replayed 126 guest vblanks at 4× in Chromium with WebGPU from the fixed slot 1 snapshot and repeated the same attack input. The first and second replay of each launch were measured in a baseline, Wasm, Wasm, baseline order. Both paths rendered 156 frames including the lead-in and enqueued 378 GPU lists per run. All eight captures matched byte for byte.
- The median window fell from 3,881 ms to 3,572 ms, an 8.6 percent increase in guest throughput. Counting only the second replay of each launch gave 3,773 ms and 3,475 ms, also an 8.6 percent gain. The scene still runs below full speed at these settings.
- The regression failed before native emission and now matches the JavaScript register results for overlapping operands, a transposed matrix, a delay slot, signed zero, a denormal result, NaN and an inherited destination mask. It also checks that the homogeneous instruction still uses the helper.
- The build completed. The selected suite passed 906 unit tests, 12 server tests and all 33 VFPU fixtures on each of the JavaScript, interpreted and Wasm backends.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
