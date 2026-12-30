# Specialize the lit textured meshes used in Attica

## Reproduction

Restored the European Chains of Olympus checkpoint at guest vblank 45,041 and replayed the same movement and attacks in the first playable fight. Each pass advanced 600 guest vblanks in muted headless WebKit with Apple WebGPU, dedicated Wasm, native-size textures and 4× internal rendering. FSR, FXAA and frame generation were disabled.

The [earlier GPU trace](2026-12-30-chains-of-olympus-webkit-4x-attica.md) tagged 1,281 opaque draws that used lighting, fog, texturing and depth across ordinary meshes and pulled strips. Neither group used dithering. The general WebKit pipeline evaluated these effects from uniforms.

## Change

Add these two exact effect combinations to the existing WebKit background compilation path. The path still starts with the general pipeline and waits for a pipeline state to reach 40 draws before requesting a specialized pipeline. It compiles one lit pipeline at a time and holds at most eight candidate states per effect combination. Other settings, including the depth and blend state, come from the original pipeline descriptor.

## Verification

Two launches per build each played the checkpoint twice. The four first-pass gameplay captures were byte identical. The scope was the Attica checkpoint in headless WebKit.

| WebKit 4× replay | First pass presented FPS | Repeat presented FPS | Longest first-pass guest vblank interval | Longest repeat guest vblank interval |
| --- | ---: | ---: | ---: | ---: |
| Before | 46.50–46.60 | 49.60–49.78 | 328–349 ms | 28–48 ms |
| After | 48.32–48.80 | 49.46–50.46 | 329–354 ms | 53–54 ms |

Both new specializations compiled in each production launch. The first-pass 95th-percentile guest vblank interval was 21.66–22.22 ms before the change and 21.50–21.68 ms after it. Later traced runs with four specialized pipelines averaged 51.18–51.59 FPS on repeats. All four compilations finished by guest vblank 15 of the first pass, before the isolated longer intervals of the repeats. Restricting the two new combinations to opaque depth-writing draws produced 51.16–51.23 FPS on repeats with similarly long isolated intervals. The replay still falls short of a sustained 60 FPS.

A separate experiment skipped fragment derivatives when the draw had no edge offset. Applying that to the general shader reduced the first pass to 37.98 FPS and gave 49.01 FPS on repeat. Removing the offset correction at compile time only for eligible specialized draws reached 47.46 FPS on the first pass and 49.78 FPS on both repeats. Both experiments stayed outside the shipping code.

Two final-build 1× passes advanced 1,200 guest vblanks each and presented 1,171 and 1,185 frames, at 57.53 and 59.11 FPS. The longest intervals were 346 and 43 ms. The two new shader families were unused at this scale.

The scheduling regression failed on the control build at the first missing undithered specialization. The extended WebKit fixture compared 18,432 pixels for each of the four lit mesh and strip variants after switching to the asynchronous pipeline. All comparisons passed. The gameplay passes recorded zero JavaScript dynarec compilations, zero Wasm failures and no WebGPU validation errors.

The production build passed. The automated run passed 1,535 unit tests, 14 server and player checks, and 243 Wasm integration and standalone tests in shard one with network cases skipped. The extended shader fixture also passed directly in headless WebKit.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
