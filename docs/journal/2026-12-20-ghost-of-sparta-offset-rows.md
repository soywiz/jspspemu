# Read offset texture rows directly from surviving framebuffer pixels

## Problem

In Ghost of Sparta the first grab tutorial on the ship presented 342 frames in 7.067 seconds at 2×. It made 685 synchronous GPU downloads. Each frame used a 128×128 texture at `0x04162400` and a 64×64 texture at `0x04162600`, both RGBA8888 with a 512-pixel stride. The active effects provided the first 68 and 34 rows respectively. The remaining columns were still available from two earlier GPU snapshots, but the code only checked partially overwritten snapshots for full-width views.

## Investigation and change

A trace inside the download callback initially appeared to show no remaining owner. That callback runs after removal from the pending map. Inspecting the ranges on entry to `resolveVramWrites` showed that the entire requested tail survived. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L1394-L1424) separates the horizontal offset, texture width and framebuffer pitch. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5967-L5976) checks the source address and buffer width against GE textures.

For matching format and stride, accept a row when the surviving span covers all its visible columns. The end of the last row need not include stride padding. Preserve the source column when copying from the earlier snapshot. An overwrite within the visible width still sends that row through RAM. No game-specific test or change to the guest bytes.

## Verification and limits

- The unit test first reported an unexpected download. After removing the full-width restriction, it caught a second problem. The first pixel of the retained tail was 11,536 instead of 11,792 because the source began 256 columns into the row. The regression checks both GPU copy regions and the saved pixel values before and after replacing the last visible pixel of one row.
- Build, 420 unit tests, isolated-server check, 48 standalone WebGPU tests and 31 targeted PSP cases passed. The added upload assertions were checked with the build and unit suite.
- A clean second boot in isolated Chrome with both workers, 2× and fast blending presented 420 frames in 7.004 seconds at the same prompt with no synchronous downloads, up from 48.4 FPS to 60 FPS. Another eight seconds with combat input produced 480 frames and no downloads. Alternating L and R released the grab. The earlier battle transition showed occasional dips.
- Both boots played the opening movie. Sampling the visible image above the subtitle area produced 375 distinct changes in 12.51 seconds before and 406 in 13.51 seconds after, without repeated A/B frames. The samples cover different parts of the movie. Later locations, including the Nexus of Atlantis, remain unverified.

## Screenshots

New Game on default difficulty. Wait on deck until an enemy grabs the player and the escape instructions appear. Both runs show the same prompt and camera mode. Enemy approach, pose and lighting vary between runs. The measured change is the removal of synchronous downloads.

![Before, Ghost of Sparta first grab tutorial on the ship](./images/2026-12-20-ghost-of-sparta-offset-rows/before.png)

![After, Ghost of Sparta first grab tutorial on the ship](./images/2026-12-20-ghost-of-sparta-offset-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
