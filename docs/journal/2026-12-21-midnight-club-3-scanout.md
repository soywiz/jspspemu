# Preserve the LCD rows of a tall render target

## Problem

Midnight Club 3 DUB Edition (ULES00108) booted, created a profile and reached the San Diego PCH Sprint. The race looked soft despite a 4× canvas. At rest 116 readbacks of 512 × 546 took place in five seconds and the WebGPU presentation counter stayed flat. The emulator was presenting the RAM copy through the native-resolution canvas.

## Investigation

The game submitted complete lists in the vblank interrupt, as L.A. Remix does. The scheduler already let guest time advance. Tracing display reads showed 556,928 bytes from 0x04000000. Both the front and back targets had a GE region of 512 × 320. A draw at 0x04088000 cleared the first target's scanout flags. That address is exactly 272 rows into the front target. Its last 48 rows overlap the back target, but they are outside the display. A temporary check on that boundary gave 111 WebGPU presentations in 3.7 seconds with zero downloads.

[PPSSPP checks the extent of a 480 × 272 display with the supplied pitch](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/FramebufferManagerCommon.cpp#L1689). [Jpcsp passes the display dimensions when drawing the framebuffer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceDisplay.java#L286).

## Change

Limit scanout invalidation and pending CPU write checks to the rows copied to the display. Retain the full pitch and width used by the WebGPU blit. The taller render target, snapshots, texture sampling and guest VRAM writes still cover the whole region. A write touching row 271 must still invalidate the image.

## Verification

- The new boundary test failed with the earlier overlap calculation. The build, 554 unit tests, six server tests, 16 WebGPU restore tests, 42 edge tests and 19 PSP display, render target and transfer tests passed.
- Chrome with JavaScript dynarec, both workers, 4× and interpolation off. Loaded slot 3 and held Cross for five seconds. The earlier build produced 66 canvas frames, 66 readbacks and 4.183 seconds of guest time. The warmed build presented 129 frames including 128 directly through WebGPU, took one readback and advanced 5.004 seconds. A repeat produced 135 WebGPU frames. The following six seconds of driving showed 164 WebGPU frames, no readbacks and 6.020 seconds of guest time in 6.020 real seconds.
- Saved slot 4 during the race, reloaded the page without instrumentation, opened the ISO and restored the race. The timer continued.

## Limits

Classify as in-game. A cold restore with other tests running reached only 89 WebGPU frames and 3.809 guest seconds over five real seconds. A sustained 30 FPS, career mode and multiplayer remain unverified.

## Screenshots

San Diego PCH Sprint from slot 3. Both captures were requested 4.75 seconds after pressing Cross. Different positions reflect the different rate of progress. Compare the diagonal edges on the buildings, the vehicle and the HUD.

![Before, Midnight Club 3 at the start of PCH Sprint](./images/2026-12-21-midnight-club-3-scanout/before.png)

![After, Midnight Club 3 at the start of PCH Sprint](./images/2026-12-21-midnight-club-3-scanout/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
