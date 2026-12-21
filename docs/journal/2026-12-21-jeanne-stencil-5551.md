# Preserve one-bit stencil operations when compositing 3D actors

## Problem

After restoring draw synchronization, Jeanne d'Arc showed the village, shadows, portraits and dialogue with no villagers. The first transfer drew the skinned actors into RGBA5551 at 0x040cc000. The second sampled it with alpha testing and blending. Disabling culling, depth, alpha testing or blending individually failed. Disabling both alpha testing and blending showed the actors on a white field. This isolated a missing alpha bit.

## Change

The game uses STST 0xffff07 and SOP 0x040000, incrementing only on depth pass. WebGPU incremented the 8-bit stencil from 0 to 1, which lost the only bit used by the PSP. The old unconditional workaround missed this combination. For 5551, evaluate the masked PSP comparison for both possible stored values. The equivalent WebGPU comparison uses reference 255, allowing increment to replace with 255 and decrement to write zero. Map REPLACE from the unmasked high bit, independently for all three outcomes. Keep clears, write protection, and other target formats on their existing paths.

PPSSPP cde820ca0632f70551369189e8f29146da5858c1 handles saturation explicitly in GPU/Software/DrawPixel.cpp and simplifies tests in GPU/Common/GPUStateUtils.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 uses byte arithmetic in the generic RendererTemplate.java stencil helper. The PPSSPP software rule reproduced the missing actors here.

## Checks and limitations

Both new unit tests failed before the change. Build, 527 unit tests, four server checks and 35 PSP graphics cases passed, including stencil masks, depth, blending and render targets. Reloaded slot 2 and skipped to Stage 1. Moved Jeanne, attacked an orc and saw the counterattack return to the board at 36/40 HP. A 5.206 s interval at 4× recorded 208 presentations, 312 vblanks, no synchronous downloads, and 5.207 guest seconds. This does not establish original hardware cadence. Moved the US disc to ingame. Intro playback still needs investigation and later battles are unverified.

## Screenshots

Same slot 2 dialogue in the village in Chrome at 4× with both workers. The fire and confetti animate independently. The restored figures now line up with the shadows.

![Before, Jeanne d’Arc village dialogue](./images/2026-12-21-jeanne-stencil-5551/before.png)

![After, Jeanne d’Arc village dialogue](./images/2026-12-21-jeanne-stencil-5551/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> jeanne d'arc no arranca

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
