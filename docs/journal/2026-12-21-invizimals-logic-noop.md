# Avoid destination-only framebuffer copies in the first Invizimals capture

## Problem

The live tracker ran smoothly, but aligning the seals dropped to 4.37 FPS at 4×. One lazy readback per frame took 205–213 ms. Counting GPU commands showed the preceding work was the bottleneck. Nine frames issued 17,820 copies of the 1920 × 1088 color surface. All 1,980 copies per frame came from the same logic operation with depth writes masked and stencil disabled.

## Change

Both [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/GPU/Common/GPUStateUtils.cpp#L778-L782) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1473-L1498) preserve destination RGB for GE_LOGIC_NOOP. The WebGPU driver now skips these draws when depth and stencil cannot change. With either side effect possible it still runs the geometry and fragment tests with color writes disabled. Clears ignore the logic operation.

## Verification

- A temporary early return restored 312 frames in 5.203 seconds with the same number of lazy readbacks. Removing CPU access to VRAM would have addressed the wrong operation.
- The regression reproduced three unnecessary feedback copies before the change. It now checks zero copies, independent depth and stencil writes and unchanged RGB in precise and fast modes. The build, 542 unit tests, four server checks, 42 WebGPU edge tests and 13 PSP GPU fixtures passed.
- In Chrome with JavaScript and both workers, 4× rendering and interpolation off, slot 4 advanced from 23 frames in 5.264 seconds to 359 in 6.000 seconds. The guest clock advanced 6006 ms in 6005 ms of host time. A 120-frame trace found no 1920 × 1088 feedback copies. The separate 2048 × 1088 surface copy and one 512 × 544 download per frame remain.
- The first alignment sequence accepted Cross inputs and advanced to the next film. Opening the menu ended the simulated video track. Moved the disc to `ingame`.

## Limits

The test camera used a synthetic red surface with concentric squares. Hardware camera latency, later missions and microphone-dependent interactions remain unverified.

## Screenshots

Both views use slot 4, the same test pattern and the same render settings. The seal angle and countdown differ because gameplay advances much faster after the change.

![Before, Invizimals seal alignment at 4×](./images/2026-12-21-invizimals-logic-noop/before.png)

![After, Invizimals seal alignment at 4×](./images/2026-12-21-invizimals-logic-noop/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

> invizimals parece que funciona con webcam, entiendo que en html podemos acceder a la webcam

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
