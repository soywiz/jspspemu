# Remove unnecessary framebuffer feedback in Infected

## Reproduction

Loaded the European release through the normal campaign and saved a local test state at the entrance to the first tutorial street. The regular Chrome build presented 1–2 FPS at both 4× and 1×. The CPU worker advanced seven guest vblanks in the instrumented baseline. The WebGPU worker requested 66,650 destination copies in approximately 5.4 seconds. Readback took about 1 ms, and none of the calls mapped a readback buffer.

Every feedback request in that window came from the same RGBA8888 additive blend. The source factor was twice the source alpha and the fixed destination factor was black. Lowering the resolution reduced the area of each copy while leaving the underlying per-triangle feedback.

## Change

Extended the existing doubled-source-alpha shader path to RGBA8888 draws with a fixed black destination factor. The existing shader computes the GE source term with integer rounding. WebGPU combines it with zero contribution from the destination. The precise option, partial channel masks and unsupported logic operations keep their existing behavior. [PPSSPP reference](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Software/DrawPixel.cpp#L393-L448) · [Jpcsp reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1706-L1779)

## Verification

- Restored the same state and repeated the instrumented 4× run. The GPU worker made zero destination feedback requests. It presented 123 frames during the approximately 5.4-second window, including startup, and the final six samples read 26 FPS.
- In the regular Chrome build at 4× with Anime4K textures and normal emulation speed, the stationary street settled at 29 FPS. After dismissing the tutorial card, sixteen samples during movement and attacks with enemies active ranged from 27 to 30 FPS, with a median of 29 FPS. Disabling texture reconstruction gave 28–31 FPS at the same stationary checkpoint.
- The new unit test failed on the previous selection logic and passed after the change. The build, 1,113 unit tests, 12 server tests and four PSP GPU fixtures passed. The fixtures covered blend, blend565, dither and texture blending.
- The PSP blend fixture also passed with fast blending enabled only for the affected blend, including source alpha values on both sides of 128. Enabling fast blending across the entire fixture exposed one-bit differences in two other source-alpha operations, so it remains a precise-mode fixture by default.
- Moved the European ISO from `@untested` to `ingame` and verified both paths. After creating the agent, the game reported a separate save warning and logged a missing `PIC1.PNG`. The Memory Stick picker could load the newly saved agent, which let the campaign continue. Later missions, multiplayer and that save warning remain open.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
