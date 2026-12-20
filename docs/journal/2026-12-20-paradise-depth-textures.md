# Keep depth in 16-bit framebuffer textures on WebGPU

## Problem

Dead or Alive Paradise (ULES-01416) fell from 30 FPS to about 14 in the first conversation. I reproduced this after starting a new game and saved the dialogue to isolated slot 2 for comparison. Loading a state was unnecessary to trigger the slowdown.

## Investigation

The game alternates two 512-wide RGBA5551 targets. Every slow texture gap began at row 272 of a 512 × 512 view at `0x04044000`. The remaining 240 rows overlap depth at `0x04088000`. Reusing the color snapshot alone still forced about 174 synchronous downloads per second, taking 463 ms/s in a steady sample. Trimming to the visible color rows would lose texels available to filtering or wrapping.

PPSSPP considers the depth channel when matching textures in `GPU/Common/TextureCacheCommon.cpp` (cde820ca). Jpcsp recognizes depth reuse in `VideoEngine.java` (00ac4d6d). Here the reference for the physical byte order is the emulator's own mirror 3 memory mapping.

## Change

The WebGPU depth decoder now expands individual depth samples into 5650, 5551 or 4444 texels. RGBA8888 still pairs adjacent samples. The resident texture's CPU read path returns the corresponding native words. Only whole aligned banks under the default translation with an intact pending write qualify. A partial overwrite or an unsupported layout still falls back to memory.

## Verification

- With the same dialogue at 2× and no input, guest seconds 95–108 averaged 14.52 FPS and 48.43% speed on `762707f3`, then 28.26 FPS and 94.30% speed with the change. The new steady sample had zero framebuffer downloads. All 14 sampled frame checksums from presentation 3 through 600 matched.
- Before the change the new 5551 case observed one download at capture. After the change all 330 unit tests passed, including physical bytes and a subsequent CPU overwrite. All five WebGPU depth comparisons and five framebuffer restore cases passed on Metal. The build and PSP cases `gpu/transfer/mirrors`, `gpu/depth/precision` and `gpu/depth/transformprecision` passed.
- The production build advanced through several lines at 26–30 FPS and saved to a separate third slot. Fine lines over the models remain visible in both versions. This change only addresses performance. Keep the game in its current category pending gameplay and rendering checks.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
