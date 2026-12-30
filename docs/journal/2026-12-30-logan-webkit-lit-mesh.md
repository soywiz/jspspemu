# Specialize hot lit and dithered meshes in WebKit

## Reproduction

Restored European Logan’s Shadow slot 5 (UCES00710) at guest vblank 25451 in headless WebKit with Apple WebGPU. The first 93 vblanks fired the weapon, and vblanks 20–64 applied a small rightward analog input. Each replay advanced 110 vblanks, flipped 109 times, and presented 108 frames. It used the dedicated Wasm CPU, native-size textures, a device pixel ratio of 1, and FSR, FXAA, and frame generation disabled. The color and depth textures each had one sample per pixel.

## Investigation

- At 4×, the initial WebKit controls spent 73–76 ms awaiting explicit depth maps in 3.22–3.66 seconds of steady replay. The 2× runs spent 1–3 ms awaiting the maps. The earlier Chrome capture measured a much larger 4× map wait. The workloads used different browser and texture settings, so the two timings do not isolate the browser effect. The same guest depth reads remain supported. [Earlier capture](2026-12-28-logan-depth-wait-profile.md)
- A bounded WebGPU timestamp sample attributed about 60 ms to render passes on the main targets at 4× and 26 ms at 2×. The longest of those passes took about 14 ms at 4×, and staged copies took about 3 ms in the same window. Two recurring draw states combined texturing, lighting, fog, dithering and depth. One of them also used pulled strips and depth clamping. [WebGPU timestamp queries](https://gpuweb.github.io/gpuweb/#timestamp)
- Compiling both variants synchronously reached 37.5–39.3 warm FPS in a scratch build, with a 644 ms interval on the first pass. Scheduling just the strip variant asynchronously reached 33.0–35.6 warm FPS. Scheduling both showed a repeatable gain without the extra initial stall. A reduced fragment shader first failed WebKit’s generated shader validation. A single-return version reached 40.4–44.1 warm FPS but discarded required depth and color behavior, so it only served as a cost probe.
- A separate 1× trace still reached about 40 FPS. It attributed 2.50 seconds of a 2.72-second replay to the Wasm execution wrapper, including guest blocks and synchronous host work. The wrapper time covers both CPU work and GPU-related helper calls. This measurement points to more work in addition to the scaled shader cost.

## Change

Use the general WebKit pipeline for the first 40 draws of each exact lit, dithered mesh state at 4×. Compile the two recurring effect combinations in the background using the same shader source and the original depth, stencil, blend and rasterization descriptor. Keep the general pipeline available during compilation and after a compilation failure. Limit each family to eight cached candidate states and schedule one of these compilations at a time.

## Verification

| WebKit 4× replay | First pass FPS | Warm FPS | Warm P95 guest vblank interval |
| --- | ---: | ---: | ---: |
| Control before change | 26.38 | 32.35, 29.84 | 53.22–53.52 ms |
| Async variants | 26.43 | 34.13, 32.93 | 51.32–52.30 ms |
| Control after change | 25.48 | 31.45, 29.52 | 52.74–55.16 ms |

Both specialized families finished compiling and were active in the replay. The first-pass longest interval was 282 ms, within the controls’ 278–292 ms range. The 2× smoke run measured 40.46 and 43.86 warm FPS, with zero candidates scheduled. Across all replays the Wasm backend reported zero JavaScript regions and zero Wasm errors. The game stays in `5. slow`.

- The scheduling regression failed without background specialization. It now covers the warm-up threshold, exact pipeline state, serial compilation, compiler failure and the scale guard.
- The new GPU fixture compared the host color buffer pixel for pixel for both the mesh and the pulled strip after the compiled pipeline took over. Both passed in headless WebKit and in Deno. The full standalone scaled-edge suite passed 84 tests. The production build, 1,516 unit tests, 14 local server tests and four captured PSP fixtures for lighting, linear filtering, dithering and depth precision also passed. The first Wasm integration shard passed 243 tests with network cases skipped.
- The two first-pass control screenshots were identical. The updated game capture matched 99.84% of pixels exactly, and 2,024 of the 2,078 differing pixels differed by at most one 8-bit RGB level. A scratch trial specializing only the fragment stage yielded more differing pixels in the same capture. The synthetic pixel comparison is exact for its fixture, with small numerical differences observed in the game capture.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
