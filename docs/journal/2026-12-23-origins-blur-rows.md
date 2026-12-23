# Bound clamped post-processing reads in the burning house

## Problem

The GE worker fetched a full 512 × 512 RGBA8888 image at `0x04170000` six times per frame. The image crosses an eDRAM mirror, so capturing its nominal size discarded resident GPU data. Tracing the vertices showed a point at V = 0, offset reductions from 136 rows to 68 and from 68 to 34, an enlargement with fractional positions and a final 68-to-272-row enlargement.

## Change

The [batch builder](../../src/core/gpu/gpu_vertex.ts) bounds fast, clamped draws with short UVs. It checks upright spans, allows separate source and destination row offsets, accounts for two filter rows, and uses the same fixed-point truncation as the GE for floating-point positions. A clamped point at V = 0 can use the first two rows. Repeating textures still need the opposite edge. The original memory fallback remains available.

## Verification

- The new [GPU cases](../../test/gpuTest.ts) originally received no bound for the clamped point or fractional blur. An initial approach also shortened a full-height copy offset by one texel. The existing test caught it and the final check keeps that case conservative. Negative cases cover wrapped and malformed geometry and disabled fast rendering.
- Restore Chrome slot 4 in Silent Hill Origins ULES00869 at the front door on the first floor. With the [destination upload fix](2026-12-23-origins-opaque-copy.md), JS dynarec, both workers and 4×, the baseline was 82 frames in 4.817 s. After bounding the reads the worker produced 172 frames and 172 VBlanks in 4.805 s (35.8 FPS, 0.597× guest speed). The fire and grain remained visible. A separate 66-frame trace counted 66 full reads at `0x04170000`. One remains per frame after a color and depth read at `0x041C0000`.
- Build, 622 unit tests, 11 server checks, 82 standalone WebGPU cases and 15 targeted PSP GPU tests passed. Other effects with rotated geometry or different filter modes still need separate profiling.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
