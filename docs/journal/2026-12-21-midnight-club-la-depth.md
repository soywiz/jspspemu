# Keep repeated CLUT16 depth reductions on the GPU

## Problem

Midnight Club L.A. Remix (ULES01144) ran at 23.2 FPS in profile management. A five-second sample found 117 presentations and 468 synchronous downloads. The 512 × 512 texture at `0x04710000` addressed a 512 × 272 depth plane through the third eDRAM mirror. Four through sprites reduced 480 × 272 to 128 × 128. The previous depth optimization required clamp, so the repeat flag made the renderer read 524,288 bytes in 32-byte runs, resolving unrelated effects as well.

## Change

For upright through sprites with a power-of-two destination and a known vertical reduction, fast mode bounds the sampled range against every endpoint. Keep a margin of two rows after the maximum V and capture the wrapped tap at row 511 separately. The existing GPU palette pass processes the intact depth plane. Other layouts keep the fallback.

[PPSSPP matches CLUT16 to depth](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/TextureCacheCommon.cpp#L1384) and [Jpcsp distinguishes native lookups from CPU decoding](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L6359). A simple clamp would change the top edge.

## Verification and limits

- The new batch case failed to acquire a resident texture before the change. It now covers the original indices, the lower margin and the wrapped row in serialized data. The WebGPU test checks all 65,536 indices and both margins with a 565 palette against CPU output.
- Build, 543 unit tests, four server checks, 15 WebGPU restoration cases and 19 PSP graphics fixtures passed.
- In the same profile menu, Chrome presented 131 frames in 5.001 seconds (26.2 FPS) with two downloads per frame. The PSP clock advanced 2.202 seconds. The remaining reads came from mixed render targets at `0x04156000` and `0x04166000`. This is still below real time.

## Screenshots

Both captures use slot 1 at 4× with JavaScript, the CPU and GE workers and interpolation off. Traffic advances behind the menu while the slot resumes.

![Before, Midnight Club L.A. Remix profile management](./images/2026-12-21-midnight-club-la-depth/before.png)

![After, Midnight Club L.A. Remix profile management](./images/2026-12-21-midnight-club-la-depth/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
