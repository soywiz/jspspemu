# Blend dithered RGB565 light and shadow layers directly on WebGPU

## Problem

The opening Spider-Man 3 (Europe) tutorial reached the square-button prompt but presented just seven frames in 5.102 seconds. At 2×, WebGPU recorded 73,779 full 960 × 544 feedback copies in that interval. There were no synchronous canvas downloads. The CPU thread spent only 156 ms running user_main in 2.2 seconds. Instrumenting the GE showed dithered RGB565 strips using source alpha and a fixed white destination factor with add or reverse subtract. Most copies were for reverse subtraction.

## Change and references

Select WebGPU source-alpha and one for these two dithered RGB565 equations in fast mode. Retain the previous paths for non-white DFIX, protected color bits, other equations, accurate mode and the disabled fast 16-bit option. Use the existing native blend factors and operation table. This is a general GE state check.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/GPUStateUtils.cpp#L666-L685) maps the guest equations to host blend operations. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/shader.frag#L871-L890) shows the destination-minus-source order.

## Verification and limits

- Before the change the native blend was undefined and the WebGPU regression counted a feedback copy. With the change the test checks all 256 alpha values for both equations and both modes, including the actual host channels and copy counts. Build, isolated-server check, 429 unit tests, 50 standalone GPU cases and 38 PSP cases passed.
- A cold restart in the same Chrome profile reached the same room and attack prompt. The new build presented 83 frames in 5.107 s and 96 in another 5.805 s. Each had just the normal 1024 × 544 presentation copy. Moving right presented 97 frames in 5.851 s. These are different moments of a live fight.
- Native blending applies the dither to the source before alpha and resolves RGB565 later. Dark tones and accumulated layers can differ from precise mode. No change to the precise shader. The first fight still runs slowly, and the rest of the campaign is unverified.

## Screenshots

First room at 2× in both runs. The enemy has advanced by the second picture. Compare the lights, pillars, carpet and quick attack prompt.

![Before, Spider-Man 3 quick attack tutorial](./images/2026-12-20-spider-man-rgb565-effects/before.png)

![After, Spider-Man 3 quick attack tutorial](./images/2026-12-20-spider-man-rgb565-effects/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
