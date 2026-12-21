# Blend overlapping night lights without a copy per triangle

## Problem

The [narrow texture fix](./2026-12-21-chinatown-wars-texture-tail.md) revealed where the GPU time went in Chinatown Wars. At the docks, 12 frames issued 6,468 full-screen RGB copies and 6,480 full-width depth and stencil copies. Two additive effects use destination alpha and its inverse. Each fragment consumes the stencil mask even when it fails the greater-or-equal depth test. Ordinary hardware depth rejection would leave a stale alpha for the next light.

## Change

In fast mode, seed host alpha from stencil. Use the fixed-function blend unit for additive RGB and compare read-only depth in [the fragment shader](../../src/core/gpu/webgpu/shaders.ts). An occluded fragment contributes zero RGB but clears both alpha and stencil. Keep the GE alpha and color tests before this step. The path requires RGBA8888, full writes, additive white destination, always-passing stencil and zero on both depth outcomes. The precise path still resolves each primitive.

The first implementation issued 52 full-width copies per frame. [Commands](../../src/core/gpu/webgpu/commands.ts) now reuses the depth snapshot until a depth write or a new command group. Consecutive mirrored draws in the same pass can reuse alpha inside the preceding scissor. Checking for identical rectangles caused an unnecessary reseed when the scissor shrank from 272 to 9 rows. Jpcsp's [software renderer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L816-L817) handles stencil on depth failure separately. PPSSPP distinguishes the two [destination factors](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/GPUStateUtils.cpp#L539-L540).

## Verification and limits

- Before the change the native blend test returned undefined and both Deno cases copied twice per pair of overlapping sprites. The expanded scenes now check depth failure, equal depth, an intervening depth write and both blend factors. Fast and precise modes give identical test pixels. The build, 537 unit tests, four server checks, 41 WebGPU edge cases and 13 PSP GPU cases passed.
- Chrome with both workers at 4× and interpolation off, same slot 5. The old path gave 39 frames in 5.207 seconds (7.5 FPS). The first change gave 142 in 5.202 seconds. The final run gave 195 in 6.501 seconds (30.0 FPS), with 6.504 emulated seconds and no CPU downloads. Full-width copies fell to two per frame. The character reached the car and triggered the ignition sequence.
- Native normalized blending can differ by a rounding step. This sample covers a night scene, not all weather or traffic. Four packets were dropped in six seconds on the silent Web Audio clock. Keep testing driving and sound before promoting the title.

## Screenshots

Chrome slot 5 at 4× with no controls held. Captures used the same host delay. The faster build advanced the game clock three more minutes, so the water and HUD differ.

![Before, Chinatown Wars at the dock under street lights](./images/2026-12-21-chinatown-wars-night-lights/before.png)

![After, Chinatown Wars at the dock under street lights](./images/2026-12-21-chinatown-wars-night-lights/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
