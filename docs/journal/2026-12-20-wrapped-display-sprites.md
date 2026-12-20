# Bound repeated framebuffer sprites and retain their wrapped filter row

## Problem

The GE worker took about 12 ms to fetch the unsampled tail of a 512-row texture in Silent Hill Shattered Memories. Fifteen adjacent through-mode sprites copied 272 rows, sometimes to a second page at X=480. A second draw used only 20 rows with bilinear filtering. Both had vertical repeat enabled.

## Investigation and change

Limiting the body alone moved the read to 0x0414b800. Bilinear filtering at V=0 still needs row 511, which shares storage with RGB565 display pages. Reading that one row through RAM triggered a full download.

- In `gpu_vertex.ts`, limit Fast capture for upright one-to-one repeating sprites entirely within a VRAM bank. Allow both display positions. Keep the two-row margin for filtering and conservative handling of reversed, projected or rescaled sprites.
- In `webgpu/framebuffer.ts`, take aligned parts of the final row from the native packed plane. Copy only uncovered columns from RAM. Preserve the same layout on deferred serialization.

## Verification and limits

- Before the change the footprint test returned no bound and the page test forced an early download. Both now pass, checking the GPU copy coordinates, byte offsets, RAM gaps and saved bytes for each display position.
- Build, 404 unit tests, server check, 43 standalone WebGPU and 16 graphics PSP tests passed. A standalone restart passed the profile selection again.
- At the same walking prompt the texture capture time fell from 756 ms over 60 frames to 10 ms over 53 frames. The latter took 2.30 seconds (23 FPS). Downloads still averaged two per frame, but now took about 6.4 ms per frame instead of 16.9. One came from loading the other display page and one from a GE transfer into main RAM.

## Screenshots

Same opening walking prompt at 2× after the interview. Idle movement and falling snow differ between launches. The flashlight and surrounding pages remain intact.

![Before, Silent Hill first street and flashlight](./images/2026-12-20-wrapped-display-sprites/before.png)

![After, Silent Hill first street and flashlight](./images/2026-12-20-wrapped-display-sprites/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
