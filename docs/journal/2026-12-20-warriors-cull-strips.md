# Keep adjacent 3D strips together across front-face changes

## Why the camera angle matters

In The Warriors (Europe), turning toward the Bumper Bash fence produced 5,444 WebGPU draws in the large submission alone. There were no synchronous canvas downloads. For 3,248 adjacent pairs of batches, the only changed GE registers were CULL, or CULL and PRIM. The existing UV strip path could not combine these small mipmapped strips. Simply dropping CULL would make some triangles disappear.

## Change

[PPSSPP tracks winding while extending PRIM runs](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUCommonHW.cpp#L1136-L1242). [Jpcsp checks the front face when scanning later draws](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2208-L2230). On the fast path, keep the first CULL value in the submitted batch and the last value in guest state. If culling is enabled and the direction has changed, make the next strip start on an odd index. The extra degenerate vertex changes winding while preserving each triangle's last vertex. This only applies to filtered, mipmapped, unweighted 3D strips sampled from RAM with depth testing and clipping enabled.

## Checks and limitations

- Before the fix the regression produced five batches instead of two. Both initial directions now match separate draws, with culling on or off, odd and even lengths, successive strips, KEEP_PREVIOUS and the final address and CULL register checked. The non-mipmapped case remains separate.
- Build, 432 unit tests, server check, 35 PSP cases including cull and strip continuation, and 50 standalone GPU tests passed.
- Swapped the compiled methods in the same isolated Chrome graphics worker to retain the exact camera position at 2×. A paired run presented 70 frames in 5.131 s and 123 in 5.117 s (13.6 to 24.0 FPS). The upload counter fell from 18,210,292 to 9,166,216 bytes. The large submission now drew about 2,330 times. It still wrapped the uniform buffer twice.
- Large combined meshes can select hardware interpolation for small triangles in fast mode. The screenshots retain the fence, signs, shadows and character. Other views and levels could still differ, and this one remains below 30 FPS.

## Screenshots

Chrome at 2×, fixed camera during the first movement tutorial. Characters continue to animate.

![Before, The Warriors looking at the Bumper Bash fence](./images/2026-12-20-warriors-cull-strips/before.png)

![After, The Warriors looking at the Bumper Bash fence](./images/2026-12-20-warriors-cull-strips/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
