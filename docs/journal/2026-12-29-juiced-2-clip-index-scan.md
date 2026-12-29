# Filter clipped indices in one pass

## Problem

The renderer evaluated primitive visibility twice when a GE batch lost any primitives to clipping. The first pass counted the surviving entries, and the second evaluated the same per-vertex flags to write their indices. The first HIN race in Juiced 2 still spent time in this path after the [near-plane optimization](2026-12-29-juiced-2-behind-near-plane.md).

## Change

Scan up to the first rejection and then copy the surviving prefix. Append later visible primitives to a reusable buffer, preserving strip winding, fan anchors, line order and sprite indices. Return an independent array so the cache can retain a result across later draws. The scratch buffer retains up to 64 KiB, and larger batches use temporary storage.

## Verification

- The new strip test performs 27 indexed reads where the previous path performed 42. It checks the original strip winding, the indices for a subsequent draw with different clipping, and the continued validity of the earlier result. All 267 focused GPU unit tests passed.
- The final implementation matched the old index sequences, primitive types and near flags in 16,384 generated batches with 2,095,104 positions. The differential check included indexed and nonindexed triangles, strips, fans, lines, points and sprites, with different viewport signs and exceptional transforms. Thirty-two batches had 32,768 positions to exercise large temporary buffers.
- Each 4× Chromium replay used slot 4 and advanced vblanks 53756–53916, presenting 159 frames. All captures had the same final fingerprint and all runs generated zero JavaScript dynarec regions and reported zero Wasm failures. In the warmed diagnostic replay, sampling one in four clipping calls counted 1.76–1.83 million visibility checks before the change and 0.89–0.92 million after it. The sampled index path spent 15.4 ms before and 9.4–10.2 ms after.
- The prototype reached 53.35–54.25 warm FPS against 51.56–52.22 FPS in its controls. In the uninstrumented rerun with the bounded scratch buffer, the controls reached 51.77–52.26 FPS and the new path reached 52.14–53.23 FPS. The complete comparison ran while the previous revision's Wasm suite was active. The ranges overlap and the race remains below 60 FPS.
- The production build, all 1,295 unit tests and all 12 serving tests passed. Eight focused PSP graphics fixtures passed on both Wasm and the interpreter. They cover near-plane and viewport boundaries, culling, raster coverage, fans, strips, and rectangles.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
