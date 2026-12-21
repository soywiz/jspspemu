# Retain direct UV transforms for GE texture mapping mode 3

## Problem and evidence

At the first Rotterdam window in Resistance: Retribution, the brickwork, rooftops and uniform lost almost all detail after a few seconds. The wall draws still requested a texture. Comparing the same addresses before and after the change in appearance showed identical index and palette samples, including the bytes uploaded with the batches. The UV scales were still 32. The raw TMAP register had changed from 0 to 0x961c33. Reading eight bits as the mode produced 51, so the vertex transform skipped the scale and offset.

## Change

Read only bits 0–1, with mode 3 using direct coordinates. Keep the original command and projection selector intact. [PPSSPP reads two bits](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUState.h#L368) and [applies the UV transform to mode 3](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/VertexShaderGenerator.cpp#L856-L864). [Jpcsp masks the mapping mode separately from projection](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5032-L5038).

## Verification and remaining risk

- The new register test failed on mode 3. The WebGPU test sampled green instead of blue on the second strip. Both now pass, including the fast combined draw and precise individual draws.
- Build, 480 unit tests, two server checks, 55 standalone WebGPU cases and 28 PSP graphics cases including all five texture matrix fixtures passed.
- A cold load of slot 3 at 4× restored the scene with its textures. Holding fire gave 90 presentations in 5.1 s. The game remains slow.
- A different run from slot 2 encountered 0x967bf5, which selects a real projection mode. Following the GE cursor revealed a float position among UV and color data being executed as a command. This separate problem can still scramble a later frame. Forcing direct coordinates for every mode would break legitimate projection and environment maps.

## Screenshots

The same saved view at the window, about two seconds after loading slot 3 without input. The smoke and parachutes move between shots.

![Before, Rotterdam wall and jacket detail from slot 3](./images/2026-12-21-resistance-texture-mode/before.png)

![After, Rotterdam wall and jacket detail from slot 3](./images/2026-12-21-resistance-texture-mode/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
