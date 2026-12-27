# Pack larger sparse GE draws without saving renderer scratch storage

## Problem and change

After the clipping improvement, Type-0's indexed line draws still copied the entire span of source vertices into the draw buffer. The existing packer handled only draws of up to 16 indices. Extend it to 128 indices and use a direct remap of guest indices. Preserve the submitted index order, reuse shared vertices and keep the bulk path for dense draws.

The first implementation changed the length and type of an array anchored in persistent states. The browser then rejected the existing plaza save. The final implementation keeps that array for short draws and stores the larger temporary remap outside the state graph.

## Verification

The regression restores a state with the old short index array, packs a 128-index line draw that references 64 distinct vertices, then verifies a second draw with reversed input. The original implementation copied 131,072 bytes into the first batch. The new implementation copies 128 bytes and preserves all referenced vertex data. On the integrated HLE main revision, the web build, 772 unit tests, 12 server tests and six PSP primitive fixtures passed.

In the same Chrome session at 4×, the same plaza save restored successfully for a controlled pair of 420-vblank combat replays. With the original packing limit, the renderer received 127,644,816 bytes of indexed line vertices in 7.71 seconds. With the extended limit, it received 367,944 bytes in 7.17 seconds. The game presented about 29 FPS, with the guest clock at 98% during the measured replay. The first fight rendered and accepted attacks. Longer combat sequences and later chapters remain unverified, so the disc stays in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
