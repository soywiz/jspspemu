# Read byte-indexed textures from an RGBA framebuffer

## Problem

After [avoiding a destination download](./2026-12-20-burnout-vram-overwrite.md), the sun effect still read two RGBA rows to look up just four bytes of one word. The indexed image starts at byte 1,920 of the first row. Its declared pitch of 512 bytes differs from the framebuffer's 2,048 bytes.

## Investigation and change

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L590-L603) uses integer lookup for selected indexed textures. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1434-L1436) applies the shift, mask and start to each index.

Allow a complete, aligned T8 view of one intact RGBA8888 snapshot. Only a single-row view can have a different pitch. Select the corresponding byte before applying the existing frozen palette in WebGPU. Save the original indices with queued draws. Swizzled, mipmapped, split or out-of-range sources continue through the existing path.

## Verification and limits

- The new WebGPU test failed to capture the texture on the previous build. It now compares the four byte lanes to the CPU decoder after changing the live palette, checks the original saved bytes and rejects a second row with the wrong pitch. Updated the existing mock pipeline caches for the two shader variants.
- In the same paused Chrome scene, applying the compiled capture method and shader in the running GE worker yielded 268 reads over 134 frames in 5.029 seconds, down from three per frame to two. The initial screen copy and a separate palette load remain.
- Build, 415 unit tests, isolated-server test, 47 standalone WebGPU tests and 15 targeted PSP cases passed.

## Screenshots

Same turn and pause menu at 2×. The flare and roadside markers should stay visible with the palette lookup running on WebGPU.

![Before, Burnout Dominator first bend with a bright lens flare and pause overlay](./images/2026-12-20-burnout-byte-clut/before.png)

![After, Burnout Dominator first bend with a bright lens flare and pause overlay](./images/2026-12-20-burnout-byte-clut/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
