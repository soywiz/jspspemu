# Reduce clipping work at the Concord start in MX vs. ATV Reflex

## Investigation

The [earlier run](2026-12-21-mx-depth-tail.md) reached 16.8 FPS with three full downloads per frame. The recent changes for Cars removed those synchronous reads here as well. Chrome at 4× with the JavaScript dynarec and both workers displayed 255 frames in 9.113 s (28.0 FPS) while accelerating from a new slot 1 on the Concord grid. The slowest second was 25.5 FPS. Splitting the smaller passes from the scene cache in the browser gave 249 frames in 9.065 s. I dropped the cache experiment.

A worker probe measured 165.17 ms in clipping 3,805 batches of the dominant triangle strips over 28 frames. Of 65,372 sampled vertices, 16,619 were outside X or Y but safely inside Z. Depth clamping was off and the viewport used a negative depth scale. The full fixed-precision transform ran even for side-plane decisions well away from every boundary.

## Change

[Primitive clipping](../../src/core/gpu/gpu_clipping.ts) now allows the existing conservative side-plane classification for ordinary geometry with unclamped depth when Z satisfies the interior test. Points near either depth plane, screen overflow, uncertain rounding and sprite endpoints keep their previous checks. PPSSPP ee224a78 in GPU/Software/TransformUnit.cpp and Jpcsp 00ac4d6d in BasePrimitiveRenderer.java check the screen bounds and unclamped depth independently.

## Verification

- The [regression](../../test/gpuTest.ts) first counted one precise transform setup instead of zero. It checks full and partial side rejection, guard overflow, exact depth boundary and both out-of-range directions with reversed depth.
- A deterministic comparison against bcedd31b found zero differences in primitive type, surviving indices or near crossings across 20,000 draws (960,000 positions, both depth signs, lines, triangles, strips and fans). The build, 207 GPU unit cases, 88 WebGPU cases, 630 total unit cases, 12 server tests and 22 PSP graphics tests passed.
- A second profile measured 93.39 ms in 4,256 batches over 31 frames. The camera and batch counts vary between runs. A nine-second acceleration replay gave 258 frames in 9.082 s (28.4 FPS). Holding Cross for 14.3 s on a longer run yielded 446 GPU frames and 892 vblanks in 15.090 s (29.6 FPS, 98.6% guest speed). The slowest second was 26.8 FPS with riders together. The entire race and other tracks remain unverified. Keep the title in ingame.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
