# Avoid a GPU round trip for an intact depth clear

## Problem

The [earlier single-pixel change](./2026-12-20-killzone-depth-probe.md) reduced the transfer size, but each guest halfword still waited on the GPU. In Killzone Liberation chapter one at 4×, the canvas read alone took 505 ms over a 2.71 s sample. Each of the 70 probes returned 65535. A repeated value by itself cannot justify reusing an old depth result.

## Evidence and change

The CPU asked for the first translated depth sample. After about 155 scene draws, the last submission that wrote depth contained a single 480 × 272 through-mode clear sprite with all four unsigned Z values equal to 65535. [PPSSPP's rectangle clear](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Software/Rasterizer.cpp#L2305-L2340) writes a constant depth inside the clipped rectangle. [Jpcsp's clear mode](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2110-L2129) distinguishes depth, stencil and color clears.

Recognize the two triangles of an expanded 16-bit through sprite in `src/core/gpu/webgpu/driver.ts`. Intersect its rectangle with the scaled scissor and record only fully covered PSP pixels. In `framebuffer.ts`, forget this information on any later depth write. Each pending depth snapshot remembers its own final clear rectangle. Single halfword reads inside that rectangle can use the clear value. Other samples, multiple reads and bulk downloads keep the original paths. The actual WebGPU draw is unchanged.

## Verification

- Before the change the regression returned the GPU probe sentinel 0x1234 instead of 0xffff. The initial test tried several probes on one snapshot, which correctly triggered the full read on its second sample. The revised test uses one snapshot per isolated probe. It covers both inside corners, a clipped row, the first column outside the sprite, nonuniform depth and changed indices.
- Build, 473 unit tests, two server tests, 54 standalone WebGPU tests and 31 graphics PSP tests passed.
- From slot 3 beside the barrel, the baseline presented 141 frames in 6.104 seconds with 157 synchronous pixel reads. The new build presented 188 frames in 6.100 seconds with zero reads. Guest vblanks rose from 344 to 365. A separate 2.70 s sample presented 81 frames without any reads.
- Moving and firing on the stairs and into the courtyard produced 137 and 152 frames in successive 5.101 s windows. Both had zero synchronous reads. Saved and reloaded slot 4 beyond the stairs. After a cold reload of the player the next two windows had 202 frames in 7.213 s and 146 in 5.209 s while firing, again with zero canvas reads. Reclassified this copy as in-game.

## Limits

These measurements cover a short stretch of the campaign. The game dropped to 26.9 FPS while climbing the stairs. Other clear shapes, vertex formats and projected draws still use the GPU.

## Screenshots

European release in Chrome at 4× with both workers. Load slot 3 beside the barrel in chapter one. Use no input and capture 4.27 seconds into each sample. The idle animation differs slightly.

![Before, Killzone campaign at the barrel beside the stairs](./images/2026-12-21-killzone-depth-clear/before.png)

![After, Killzone campaign at the barrel beside the stairs](./images/2026-12-21-killzone-depth-clear/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
