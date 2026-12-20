# Avoid a render pass break for each double-alpha triangle

## Problem

After reaching the grid in Gran Turismo, the 4× camera tour produced 18 frames in 3.30 seconds. WebGPU made 35,238 copies of the 1920×1088 color region. Racing added a second set of copies in the mirror. The GPU worker spent much of its time waiting. No host readbacks appeared in the trace.

## Investigation and change

All sampled feedback calls came from dithered RGBA5551 strips using additive blending with source factor 2a and destination factor 1 − 2a. Stencil was disabled in those draws. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L377-L383) uses REPLACE_BLEND_PRE_SRC_2X_ALPHA for that pair. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererTemplate.java#L1725-L1768) computes the factors from the source alpha.

In fast mode compute the source term with the existing integer shader operation before doubling and saturating output alpha. WebGPU adds this color to the destination scaled by one minus the output alpha. Only RGB is writable. Keep the existing restrictions for format, dither, bit masks and logic operations. The precise path still reads the previous color and uses signed factors.

## Checks and limitations

- The unit test originally selected no native blend. The WebGPU test saw one copy instead of zero. Both now pass, including all 256 alpha levels on dithered RGBA5551, the existing white destination case and the precise reference calculation.
- Build, 457 unit tests, both player/server tests, 50 standalone WebGPU checks and 35 PSP cases including blend, blend565, dither and texture blending passed.
- Replayed slot 1 at the Apricot Hill start with both workers and 4× rendering. Disabling the new factor yielded 8 presentations in 5.63 s with 44,809 full-screen and 23,960 mirror-region copies. Enabling it gave 55 presentations in 5.17 s, with only the usual one 2048×1088 copy per frame. The first run overlapped part of the PSP suite. A separate earlier race sample gave 7 in 5.18 s.
- Saving while the open ISO had just been moved failed on a rejected promise. Reopening the file from its new path, starting the race and saving again allowed repeated restores. This does not resolve errors from a file disappearing during use.
- Fast mode clamps a negative destination factor at zero above half alpha and quantizes later. Subtle shading or brightness differences can occur. The race still runs well below real time. CPU setup and individual draws for short textured strips remain expensive.

## Screenshots

Same 4× view just after the start from slot 1. The clock reads 0.583 s before and 0.483 s after. The slight difference in car positions and acceleration prompts reflects the capture timing.

![Before, Gran Turismo starting straight with the mirror and three other cars](./images/2026-12-20-gran-turismo-double-alpha/before.png)

![After, Gran Turismo starting straight with the mirror and three other cars](./images/2026-12-20-gran-turismo-double-alpha/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al intentar entrar en una carrrera lleva más de 1 minuto así y no avanza

> haz que el emulador tenga una escala de 4x por defecto

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
