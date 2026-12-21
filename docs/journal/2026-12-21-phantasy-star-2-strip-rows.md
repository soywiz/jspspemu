# Keep orthographic strip reductions inside the current eDRAM page

## Problem

The Phantasy Star Portable 2 (ULES01439) face editor made three 512 × 544 canvas readbacks per presented frame. The GE sampled a 512 × 512 texture at 0x04154000. Its declared extent crossed the eDRAM mirror, so capturing the whole texture failed and reading the aliased tail synchronized unrelated GPU writes. The earlier tiled display copy improved sharpness but left this separate reduction intact.

## Investigation and change

A trace showed ten alternating vertices in a 3D strip, with a constant W and normalized short UVs. Treating V as a through-mode texel count gives 8704. Both [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/VertexDecoderCommon.cpp#L415) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VertexInfoReader.java#L826) divide by 32768. Applying the GE scale of 2 and the texture height gives 272 rows. A temporary capture with two additional filter rows eliminated the readbacks.

Fast mode now checks all column pairs before bounding such captures. The row limit requires a clamped, unmorphed strip with independent axes, matching top and bottom V across columns and an aligned viewport. Perspective, sheared, offset, repeated, inconsistent and precise draws retain their previous capture paths. The original snapshots still govern CPU reads.

## Verification

- The new regression failed with an undefined upper bound before the change. It now returns 274 for the recorded strip and 138 at half the UV scale. It checks fallback cases too.
- Build, 560 unit tests, 11 server tests, 16 WebGPU restore tests and 43 WebGPU edge tests passed.
- In Chrome with both workers, the same slot 2 scene at 4× and JavaScript dynarec presented 90 frames in 3.000 s before and 90 in 3.001 s afterwards. Canvas readbacks fell from 270 to zero. The game continued to swap every two vblanks.

## Limits

This saves synchronization work in a scene already at its intended cadence. Other projection types can still reach the slower full-view fallback.

## Screenshots

Face 4/20 from slot 2. Idle animation and background phase vary. The same image detail should survive the change.

![Before, Phantasy Star Portable 2 face editor at 4×](./images/2026-12-21-phantasy-star-2-strip-rows/before.png)

![After, Phantasy Star Portable 2 face editor at 4×](./images/2026-12-21-phantasy-star-2-strip-rows/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
