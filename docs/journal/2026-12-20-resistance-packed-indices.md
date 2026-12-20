# Read T8 indices from the native 16-bit framebuffer plane

## Problem and investigation

Resistance: Retribution (Europe) rendered a 128 × 128 RGBA5551 image at 0x040d4000 and sampled it as a 256 × 128 linear T8 texture with a 256-byte pitch. Every descent frame forced a synchronous 128 × 256 canvas read. The call stack led from OptimizedBatch to readBytes for the texture. There was no guest CPU read of the target. Restricting this lookup to RGBA8888 left the packed 16-bit plane unused.

## Change

Use the native pitch and column for a complete word-aligned view of one color snapshot. The existing compute shader reads the original bytes from the packed plane, then applies the draw's palette. When saving a queued batch, reconstruct the corresponding original bytes from the expanded color, including one-byte tails. The bounds, pitch, ownership, swizzle and mipmap guards remain in place.

See [PPSSPP's indexed sampling](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L590-L603), [Jpcsp's palette selection](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1434-L1436) and [the earlier single-row case](./2026-12-20-burnout-byte-clut.md).

## Verification and limits

- The new WebGPU case failed at capture on the old build. It checks two offset rows, GPU colors, saved indices against the normal VRAM path and rejection of an overrun. Build, isolated-server check, 427 unit tests, 49 standalone WebGPU tests and 31 PSP cases passed.
- In isolated Chrome at 2×, switching the compiled capture method during the first Rotterdam parachute descent changed 96 synchronous downloads in 96 frames over 5.158 s to zero in 104 frames over 5.153 s. Different points in the moving sequence preclude a precise speed comparison.
- A prior run ended with a five-second GE reply timeout during list polling. The next boot reached the first firefight. While firing, 41 frames in 5.103 s required zero downloads. The main guest thread used 2.156 s of a separate 2.215 s window. Performance and the earlier timeout still need investigation. The later Rotterdam boss was not tested.

## Screenshots

Successive parts of the descent with the same renderer settings. Watch the warm sky, smoke and parachute edges.

![Before, Resistance Retribution parachute descent over Rotterdam](./images/2026-12-20-resistance-packed-indices/before.png)

![After, Resistance Retribution parachute descent over Rotterdam](./images/2026-12-20-resistance-packed-indices/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
