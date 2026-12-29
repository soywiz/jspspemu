# Reuse decoded WebGPU textures across save-state restores

## Investigation

After the Wasm artifact cache removes most interpreter work, the first race restore in Juiced 2 still has a roughly 110 ms second vblank interval. Two Chromium traces placed about 71 ms of renderer work inside that interval. The largest transfer processed 1,339 batches in 40–42 ms. The WebGPU API probe counted 53 synchronous render pipeline creation calls taking less than 1 ms in total. The first GPU queue fence in an artifact-cached run remained pending for about 29 ms. These times overlap.

A second restore in the same game still recreated 466 textures and uploaded 410 texture images during that interval. The existing texture cache already compares capture bytes, palettes and decode parameters on the first use of each submission.

## Change

Keep the decoded texture cache and its scaled images when resetting the GE for a save-state restore. Keep resetting display attachments and clipping state. The first submission revalidates the source texture using the existing cache checks. A new game or guest program still releases cached textures, including after a restore that has yet to submit a draw.

## Verification

The new unit regression failed when the reset discarded an unchanged scaled image. It now verifies reuse for identical bytes, a new scaled image after a palette change, and release on a full reset after a partial reset with no intervening draw.

Chrome restored the first Juiced 2 HIN race at slot 4 with Wasm, 4× and xBRZ. The four repeat loads in the same game presented 89 frames over 90 vblanks and produced the same final canvas fingerprint. The worker compiled zero JavaScript regions and reported no errors.

| Second restore | Second vblank interval | Texture creations in interval | Texture uploads in interval |
| --- | ---: | ---: | ---: |
| Discard decoded textures | 53.3–55.1 ms | 466 | 410 |
| Retain decoded textures | 42.8–43.3 ms | 27 | 2 |

Each setting was measured twice. The first load in a fresh renderer still recreates the race textures. The change improves repeat loads and Juiced 2 remains in the slow category. The production web build, 1,299 unit tests, and 12 serving tests passed. Seven PSP fixtures covering exact texture sampling, CLUTs, filtering, texture rotation, mipmaps, and splines passed on both Wasm and the interpreter.

## Driving replay

Replayed 600 vblanks after loading the same checkpoint, with scripted acceleration and two steering intervals. Both versions ran with 4× rendering, Wasm and xBRZ. The discard control averaged 57.44 FPS in a fresh worker, 58.30 FPS on repeat load and 64.92 FPS in turbo. The release averaged 57.47, 58.28 and 64.26 FPS respectively. Its first 120-vblank segment averaged 54.28 FPS on the normal-speed repeat load, and the final three were approximately 59.9 FPS each. Its final turbo segment averaged 83.83 FPS. Each run presented 599 frames, emitted zero JavaScript regions and reported zero Wasm failures. The turbo runs produced the same final canvas fingerprint. The repeat-load improvement did not raise sustained throughput in this comparison.

The production player identified itself as `25716775`, loaded Juiced 2 and MediEvil twice each within the same game, and launched the bundled Cube demo. Chrome reported no errors or error dialogs.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
