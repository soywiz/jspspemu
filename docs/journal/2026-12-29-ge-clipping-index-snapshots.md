# Reuse clipping snapshots across GE transforms

## Problem

The GE clip cache recomputes visibility when the camera or clipping registers change. In the first HIN race in Juiced 2 it usually sees the same mesh and index order. The cache reused the mesh bytes but copied the index array and allocated new transform and register storage after every recomputation.

## Change

Keep the independent index copy when all words match. Replace it when the index order changes or the previous view was borrowed. Update the clipping entry's private transform and register storage in place. Published arrays remain independent of future writes to the GE's geometry buffers.

## Verification

- The updated cache test counted three index copies across three transforms before the change and one afterward. It also checks a transition through borrowed geometry and mutation of the recycled index array. The production web build, 1,299 unit tests, and 12 serving tests passed.
- Six PSP fixtures passed on both Wasm and the interpreter. They cover exact near clipping, the guard band, homogeneous clipping, culling, triangle strips and triangle fans. The first fixture command used two shortened names and reported missing files. Both passed using the full fixture names.
- A separate Chromium replay at 4× with xBRZ counted 93,633 index copies and 66.80 MB of index data in the control. The new path made 1,199 copies and copied 0.64 MB. Both runs advanced 160 guest vblanks in the same scene and presented 159 frames.
- Four launches per build in Chromium produced a warm median of 56.00 FPS for the control and 57.76 FPS for the change. Warm turbo medians were 58.00 and 58.19 FPS. The warm captures had identical final canvas fingerprints. Turbo produced two final fingerprints across both builds, so that comparison cannot establish image equivalence. All runs generated zero JavaScript regions and reported zero Wasm failures or page errors. Two Wasm integration runs overlapped these measurements.

Two prototypes reused temporary vertex flags or rejected complete batches using a bounding box behind the near plane. The temporary flag trials overlapped the controls and the bounding-box trial reached 58.02–58.85 FPS in turbo against 60.32–60.92 FPS in its controls. Both stayed out of the renderer. Juiced 2 remains in the slow category.

The previous full `npm test -- --wasm` run on `e4ad46b5` completed with 1,297 unit tests, 12 serving tests, and 818 PSP integration cases passing.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
