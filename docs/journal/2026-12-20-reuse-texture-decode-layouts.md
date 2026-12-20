# Avoid rebuilding the mipmap layout on every draw

## Finding and change

The Warriors submitted mostly filtered mipmapped meshes. The graphics worker spent 51 of 1,995 samples building a string from level addresses, strides and dimensions, plus time comparing those strings in the texture cache. A probe keyed by base address found 354,568 unchanged layouts out of 354,960 lookups. The address itself is insufficient because a later draw can change a higher mip level, CLUT interpretation or swizzle.

TextureState now compares numeric values with the current texture's immutable layout. It returns the same array on an exact match and builds a new one when any decode input changes. The string for older texture versions is only needed on a cache miss. The source bytes, mip ranges and palette checks still run as before.

## Checks and limitations

- The regression failed against the string implementation. It now verifies identity reuse for changes to wrapping, filtering within the same mip count and inactive levels. It checks invalidation for high and low address bits, width, dimensions, format, active level count, swizzle, alpha mode, CLUT mode and extended palette loads.
- Build, 435 unit tests, server check, 10 PSP texture and CLUT cases and 50 standalone GPU tests passed. Existing tests also exercise alternating versions and changed bytes at the same address.
- Switched the two compiled methods together in isolated Chrome at the same camera angle at 2×. The previous version presented 142 frames in 5.969 s and the new one presented 150 in 5.970 s (23.8 and 25.1 FPS). This still varies with load. If the decoder gains another setting the comparison and construction must both include it.

## Screenshots

The camera and scale stayed fixed while the characters animated.

![Before, The Warriors textures on the Coney Island fence and ground](./images/2026-12-20-reuse-texture-decode-layouts/before.png)

![After, The Warriors textures on the Coney Island fence and ground](./images/2026-12-20-reuse-texture-decode-layouts/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
