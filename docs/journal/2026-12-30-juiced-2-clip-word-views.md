# Reuse WebGPU clipping comparison views

## Problem

The GE worker already keeps independent copies of borrowed vertex buffers for its clipping cache. On an aligned lookup, the byte comparison created separate word views for the incoming vertices and the saved copy. In the first Juiced 2 HIN race this repeated across about 125,000 sampled comparisons during one warm replay.

## Change

Use one word view over the live vertex transfer and retain a word view for an independent clipping snapshot after a draw matches it byte for byte. Compare subsequent aligned draw ranges directly and compare their remaining bytes individually. Offset checks keep unmatched views on the existing byte comparison path. Continue to validate the transform, indices, clip registers and every vertex byte.

## Verification

The regression checks that repeated aligned draws use the stored word view after the initial byte comparison. It invalidates the clipping result when the recycled buffer's vertex coordinates or final byte change and checks the byte comparison fallback on an unaligned view. The build, 291 focused GPU cases, all 1,729 unit tests and 14 server checks passed on the updated main. Five Wasm PSP integration fixtures passed for guard bands, homogeneous clipping, XY culling, indexed primitives and triangle strips.

A sampled 240-vblank headless WebKit replay at 4× estimated about 82 ms in the cache's byte comparisons on a warm control and 56 ms with an initial version that created the word views eagerly. The surrounding clipping work and end-to-end frame rate varied between launches. Each warmed sample used the Wasm CPU with separate GE and compiler workers, WebGPU and xBRZ.

A bundle comparison swapped only the GE worker. The two warm WebKit controls reached 44.26 and 45.21 FPS. The eager version reached 44.83 and 45.67 FPS. The Chrome pair reached 54.99 and 55.58 FPS. In three WebKit turbo pairs, the eager version's first restores reached 39.97–41.38 FPS against 42.50–43.57 FPS in the controls. Warm ranges were 44.89–45.95 and 45.29–46.61 FPS. This prompted the change to retain the snapshot's word view only after a match. Every run presented 239 images over 240 guest vblanks and reported zero Wasm failures or JavaScript dynarec compilations. The warm normal-speed captures matched pixel for pixel in the game area within each engine.

With lazy creation, the two WebKit turbo repeats presented 43.25 and 44.65 FPS against 41.33 and 43.36 FPS in their controls. First-restore rates were 38.39 and 42.22 FPS against 35.22 and 42.03 FPS. At normal speed, the warmed pair reached 44.93 FPS with lazy creation and 44.60 FPS in the control. In a separate Chromium pair on updated main, the warm rates were 55.49 and 54.95 FPS. All comparisons presented 239 images over 240 guest vblanks, matched captures in the game area, and ran with zero JavaScript dynarec compilations or Wasm failures. Juiced 2 remains below full speed at these settings.

## GE message grouping trial

A scratch build sent `finishWrites`, `vblank` and the next enqueue together when the CPU produced them in the same task. The warmed WebKit trace measured 86–91 ms spent in CPU-side enqueues after grouping against 491–513 ms in the controls. Warm throughput stayed at 44.49–44.71 FPS against 44.17–44.52 in the controls. The grouped replays presented 238 frames over 240 guest vblanks, compared with 239 in the controls. The grouping stayed in the diagnostics given the overlapping rates and lower presentation count.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
