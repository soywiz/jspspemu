# Invizimals uses the browser camera through the PSP USB interface

## Problem

The European release (UCES01241) played its introduction and then displayed “Conecta una cámara” indefinitely. The missing optional Memory Stick update packs were a distraction. The game reached the first mission without them. The loader reported five unresolved sceUsb functions and thirteen sceUsbCam functions. The new import test initially failed with a missing sceUsb module.

## Change

The USB module tracks running drivers, product activation and camera connection. The guest queues JPEG reads and polls them against the latest host frame. The camera reports a fixed outward-facing lens. Microphone reads deliver silence paced by the PSP clock. Compared the [PPSSPP USB state bits](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceUsb.cpp) and [frame sizes and pending reads](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceUsbCam.cpp) with [Jpcsp's driver identifiers and poll behavior](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUsbCam.java). An empty camera keeps the request pending until an image arrives.

The player offers a translated camera button only when requested. A user click starts video-only [getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia). Capture crops to the requested aspect ratio and reduces JPEG quality as needed. Only one frame can be outstanding to the CPU worker. The main-thread player uses the same camera port. The menu, hidden tab, page exit, game stop and load-state paths release capture. The live stream and host cache stay outside save states. Images already delivered to PSP memory may remain in saved game data or a memory snapshot.

## Verification

- Built the app and passed 542 unit tests, four server checks and eleven PSP JPEG fixtures.
- The browser test covered permission denial, cancellation during a late grant, JPEG sizing and stopping capture. Tests used a synthetic canvas stream only.
- On localhost in Chrome with both workers, the game requested 480 × 272 at 30 Hz with a 32 KiB frame limit. After a clean reload, slot 3 opened without requesting hardware. Selecting the camera passed the live pattern through sceJpeg to the tracker. Disconnecting stopped the test track. A red field followed by nested test squares triggered the trap and alignment sequence. Restoring slot 4 released the prior track and offered connection again.

## Limits

Physical cameras, actual cards, voice input, additional camera controls and later missions remain unverified. The alignment scene runs slowly at 4×. Graphics profiling found 1,980 full-screen feedback copies per frame in that scene.

## Screenshots

The first mission at 4× with JavaScript and both workers. The original build cannot leave the camera prompt. The second view is a few seconds after connecting the moving test pattern at the same checkpoint.

![Before, Invizimals first camera scan](./images/2026-12-21-invizimals-usb-camera/before.png)

![After, Invizimals first camera scan](./images/2026-12-21-invizimals-usb-camera/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> invizimals parece que funciona con webcam, entiendo que en html podemos acceder a la webcam

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
