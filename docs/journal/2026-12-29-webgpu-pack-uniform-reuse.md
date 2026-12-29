# Reuse unchanged framebuffer pack parameters

## Investigation

Replayed 600 guest vblanks in the Attica combat checkpoint in headless Playwright WebKit with Wasm, 4× rendering, native-size textures and FSR, FXAA and frame generation disabled. The same browser configuration and Apple WebGPU adapter ran all trials. Every sample recorded zero generated JavaScript regions and zero Wasm failures.

Three shader trials left warmed throughput around 42–45 FPS, within or below the 43–45 FPS controls. The pack-and-unpack texel trial and the variant sharing the vertex reciprocal across depth and texture calculations both produced first-pass intervals above 1.5 seconds while requesting a new shader program. A version discarding out-of-range depth before sampling textures averaged 33 FPS on the first pass and 45 FPS after warming. Changing the resident submission fence to a group of 16 without a presentation boundary produced 41.2 warmed FPS. Forcing queue writes for all geometry uploads produced 45.6 warmed FPS. These trials stayed out of the shipping renderer.

## Change

Keep the four framebuffer pack parameters already uploaded to the uniform buffer until their values change. Each pack still binds its own source textures and destination buffer and dispatches the same work. The queue receives new parameters when the color range, depth range, format or deferred-stencil source changes.

## Measurements

The scratch trial counted 21,525 pack passes across boot and two combat replays. Only 10,992 required a uniform update, a reduction of 49%. The replay with reuse reached 43.4 FPS on its first pass and 46.0 FPS after warming. The latest control reached 42.2 and 45.6 FPS respectively. The comparison establishes less GPU command traffic. Sustained throughput still overlaps the controls and remains below 60 FPS at 4×.

A second comparison bracketed the production implementation with two launches of the pinned control. The first-pass rates were 42.77, 42.78 and 42.71 FPS. The repeated passes presented 456, 462 and 456 images in about 10.05 seconds per pass, or 45.37, 45.99 and 45.41 FPS. The production replay retained the same render scale, sample count and presentation settings as the controls.

## Verification

The existing resident-framebuffer regression now executes an identical pack twice and checks that both dispatches occur with one uniform write. Changing from the deferred color snapshot to a full mapped color and depth readback must upload new parameters. The regression reported two uniform writes before the fix. All 277 focused GPU unit cases passed after the change. The first web build caught an array method unsupported by the project's TypeScript library target in the new assertion. The corrected build passed, along with 1,497 unit tests, 14 serving tests and 140 cases in the Wasm integration shard that includes the standalone WebGPU suites.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
