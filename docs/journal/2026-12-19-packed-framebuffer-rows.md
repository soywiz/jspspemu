# Keep the edges of mixed-format textures on the GE

## Problem

The Attica fight in Chains of Olympus still downloaded a surface every frame. The RGB565 strips covered the center of the image. Their upper and lower margins came from an earlier RGBA8888 target at the same byte pitch. Increasing the snapshot pool had kept that target alive but the texture matcher only recognized the current pixel format.

## Change

For gaps entirely owned by that earlier write, expand each saved word into two RGB565 colors with a WebGPU compute pass. Reuse the result across windows of the same snapshot. A partial overwrite or mismatched layout keeps the RAM fallback. Saved states read the same halfwords directly from the original snapshot.

## Verification

- The regression initially downloaded once. It now checks zero downloads at capture and upload, one dispatch for both margins, copy offsets, saved colors, and a later partial overwrite.
- Build, 259 unit tests, the isolated-server test and five PSP graphics cases passed.
- After startup, a 25-second profile of the 2× fight showed no synchronous downloads. Texture capture took 3.9 ms per second. Guest speed remained around 68% with the main thread consuming roughly 935 ms per second on the CPU worker.
- An independent eight-second recording of attacks and fire effects had 83 ordered presentations, zero reversals or duplicates and no RAM display fallback. Other scenes and pitch combinations remain unverified.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
