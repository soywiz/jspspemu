# Retain mesh clipping results across small GE transfers

## Problem

The first courtyard of Killzone Liberation (Europe, UCES00279) interleaves a 223-batch scene with five-batch and single-batch transfers. Each short transfer shrank the clipping history. A 2.2 s GPU-worker probe found zero matching input bytes at the current slots despite repeatedly drawing the courtyard. Looking up batches by a single accumulated frame offset matched only 8.1 MB of 32.8 MB because the submission order also varies.

## Change

`GeClipCache` in `src/core/gpu/gpu_clipping.ts` keeps separate slot arrays for transfers below 16 batches and larger ones. The threshold is an eviction heuristic. Reuse still checks vertex data, indices, primitive, near-plane tracking, registers and transform. Both histories are cleared on reset. The small history can retain additional source buffers.

## Verification

- The new interleaving regression in `test/gpuTest.ts` first lost the cached result. It now reuses an unchanged scene and rejects modified input and cleared entries. Build, 516 unit tests, two server tests and 28 PSP graphics cases passed.
- A prototype reduced accumulated time in the large transfer's clip calls from 886 to 53 ms per 3.3 s with the camera still. On the built player, compared every result to clearing an independent cache and recalculating it. All 10,001 calls by the ramp and 11,304 by the door matched, with 4,366 and 10,872 actual hits.
- Four alternating 3.56 s samples at the door yielded 104, 130, 133 and 109 presentations with the split off, on, on and off. Combined rates were 29.9 and 36.9 FPS. Holding fire gave about 29 FPS either way. Moving down and shooting went from 128 frames in 5.117 s to 133 in 5.100 s. It still fell short of real time. Mesh reuse leaves the repeated indexed framebuffer passes to investigate.

## Limits

The animated captures differ in shading and the idle pose. They are a visual check. The separate per-draw comparison tested clipping correctness directly.

## Screenshots

Chrome at 4×, slot 4 in the first courtyard, no input for about 4.4 seconds after requesting the restore. The ammunition display remains at 4/120.

![Before, Killzone courtyard door and steps at 4×](./images/2026-12-21-ge-interleaved-clipping/before.png)

![After, Killzone courtyard door and steps at 4×](./images/2026-12-21-ge-interleaved-clipping/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
