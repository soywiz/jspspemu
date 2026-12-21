# Restore short swizzled textures in Angry Birds

## Reproduction and diagnosis

Drawing back the slingshot in level 1-2 left the bird hanging in mid-air at both native resolution and 4×. The two four-vertex triangle strips were present in batches 9 and 28 of 39. Both used the same swizzled RGBA8888 texture at 0x08bf0880, with one visible texel and a four-pixel pitch. The first word was white in guest RAM and in the captured batch. The decoder rounded the number of eight-row tiles down to zero, leaving transparent pixels.

## Change

PPSSPP cde820c in GPU/Common/TextureCacheCommon.cpp and Jpcsp 00ac4d6 in VideoEngine.java both cover partial tile rows. PixelConverter now addresses a swizzled tile as 16 bytes by eight rows, even when only part of the tile is visible. MipmapState uses the offset of the last required byte to capture padding between tiles without demanding the trailing unused rows. Aligned whole tiles keep the existing word-copy path.

## Checks and risks

The old decoder lost the white texel. A second regression exposed a 128-byte capture for a four-row T4 image that needs 192 bytes to reach the second tile. Added narrow, truncated input coverage too. The build, 490 unit tests, two server checks, 56 standalone WebGPU cases and 31 PSP graphics tests passed. Both bands were visible at 1× and 4× in Chrome. Level 1-1 finished with 32,440 points and three stars, and the results screen was saved in slot 3.

Short multi-tile textures now capture a larger source range. Inputs near memory boundaries and unusual pitches deserve further coverage. Block-compressed textures keep their existing size calculation. Thin seams on the results panel are a separate issue.

## Screenshots

Same slot 2 and camera at 4×, holding the analogue stick down and left for one second. Both strips now connect the bird to the fork.

![Before, Angry Birds level 1-2 with the slingshot drawn back at 4×](./images/2026-12-21-angry-birds-swizzle/before.png)

![After, Angry Birds level 1-2 with the slingshot drawn back at 4×](./images/2026-12-21-angry-birds-swizzle/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
