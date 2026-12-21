# Specialize the WebGPU shader for ordinary textured meshes

## Problem

The [xBRZ cache change](2026-12-21-xbrz-working-set.md) removed repeated scaling work in Chains of Olympus. The 4× menu still spent most of its time waiting on rendering. A diagnostic with one pixel of scissor coverage per draw reached 60 FPS. Omitting all unscaled 2D layers recovered very little. Blended textured geometry accounted for the largest difference.

## Investigation and change

A temporary shader with a shortened sampling path gave about 45 FPS. Keeping the sampler and constraining which effects the compiler needed to consider gave about 50. Combining both saved little more and required distinguishing bicubic fallback from a successful upscale. Kept the general sampler.

Fast mode now passes a single WebGPU override mask for textured triangles whose effects all fit the mask. Lighting, fog, depth, depth clamping, strip culling and magnification still vary dynamically. The compiler can eliminate unrelated paths from both shader stages. All other combinations and precise mode use the complete mask. The packed and string pipeline keys distinguish both variants. No shader is compiled per individual combination of effects.

## Verification and limits

- Before the change the new unit test observed the same pipeline for both variants. It now checks reuse, excluded flags and both key formats. The first GPU fixture used the default flat shading, which correctly selected the full shader. A smooth strip exercised the specialization. All 18,432 RGB samples at 4× matched the full shader, including the xBRZ edges.
- Build, 504 unit tests, 2 server checks, 61 WebGPU cases and 28 PSP graphics cases passed.
- Chrome with both workers, fast settings and xBRZ presented 247 images in 5.101 s on the menu, up from 190 in 5.102 s with only the cache change. No synchronous downloads occurred.
- At Attica, loaded slot 2, dismissed the attack tutorial, moved and used light, heavy and grab attacks. The first 5.1 s produced 204 frames and 5.03 s of guest time. Repeating the sequence produced 237 frames in 5.11 s and 306 vblanks. Both channels filled all 234 audio callbacks per run. Before both optimizations a warm run produced 151 frames in 5.10 s. Enemy positions vary between runs.
- Rechecked the intro from slot 3. It produced 201 distinct pictures in 6.71 seconds, no alternating pair, and 328 complete audio callbacks in seven seconds. Before the optimization it had also completed the transition to the first fight. Slot 1 restored the menu across launches.
- Moved the European disc to `perfect` based on these checks. This covers the opening area only. Frame rate varies with the scene and is below a locked 60 FPS. Another pipeline can add compilation time the first time a mesh and render state occur together.

## Screenshots

The same slot 1 menu at 4× with fast blending and xBRZ, captured 2.7 seconds after the load helper returns. The fire, smoke and idle movement are animated. The controlled pixel comparison uses a fixed synthetic mesh.

![Before, Chains of Olympus with textured menus and scene geometry at 4×](./images/2026-12-21-textured-mesh-shader/before.png)

![After, Chains of Olympus with textured menus and scene geometry at 4×](./images/2026-12-21-textured-mesh-shader/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> ahora quiero que investigues el god of war. Lo primero es que falla geometría ya en el menú principal, y el menú principal va a 4~5fps. Intenta mejorarlo todo lo que puedas

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
