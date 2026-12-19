# Keep depth aliases in WebGPU when texturing from a color surface

## Problem

The Fort Baxter scene submitted two sprite batches using a 512×512 RGBA texture. The 320 color rows ended at 0x04128000. The next 160 RGBA rows were the physical bytes of the 16-bit depth buffer. Reading those bytes into the texture forced two full color and depth downloads per frame.

## Investigation and change

Limiting the probe to 320 rows raised the stationary rate to about 30 FPS. The game uses repeat addressing and filtering, so omitting the remaining texels could change border samples. Instead, capture the overlapping depth snapshot and convert pairs of samples to physical eDRAM words in a compute pass. Reuse the conversion buffer and distinguish the pipeline from RGB565 unpacking. Saved textures use the matching inverse permutation. Reuse is restricted to intact, 512-wide planes of whole aligned 16 KiB banks under the default translation. Other layouts keep the existing RAM path.

## Verification and risks

- A unit test initially downloaded a snapshot immediately. It now defers the download, compares every depth word of the saved texture with a CPU read and checks a later overwrite. The Deno WebGPU check matched all 163,840 samples against mirror 3 address translation. Build, 283 unit tests, server checks and five PSP graphics cases passed.
- In the 2× browser player the stationary scene reached 29–30 FPS with one download per frame instead of three. Replaying a roughly ten-second input sequence from the motorcycle save went from 204 frames in 9.97 s to 257 and 266 frames in 9.99 and 10.01 s. The exact route differed after collisions. All three warm windows used WebGPU.
- The remaining small readback was triggered by CPU stores into VRAM used for command lists. The GPU path is sensitive to changes to the native memory bank layout. The direct comparison test guards this relationship.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
