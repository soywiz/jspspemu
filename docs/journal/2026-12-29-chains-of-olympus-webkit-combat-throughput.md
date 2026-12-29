# Measure Chains of Olympus combat throughput in WebKit

## Replay

Restored a checkpoint from live combat in Attica after dismissing the tutorial in the European release, UCES00842. Replayed movement and attacks relative to the same guest vblank. The base configuration used Wasm, native-size textures, a single render sample and disabled FSR, FXAA and frame generation. The headless Playwright browser used the Apple WebGPU adapter. The browser probes counted presented PSP images. An initial run also counted framebuffer flips and found the same counts for flips and presentations.

## Results

- The 600-vblank 1× WebKit runs without per-syscall timing produced 55.3 and 55.5 FPS on their first passes and 59.0 and 59.7 FPS on the repeated passes. The matched earlier 4× Chromium replay reached 59.3 FPS after warming up. Production WebKit controls at 4× delivered 47.0–47.6 FPS on repeated passes. In a separate instrumented 1× comparison, the Wasm and JavaScript backends reached 54.3 and 52.9 FPS after warming up. Their first passes reached 46.5 and 38.9 FPS respectively.
- At device scale factor 2, the 900-vblank 1× passes without filters reached 55.6 and 57.7 FPS. With FSR and FXAA enabled at a presentation height of 1714 pixels they reached 49.7 and 49.5 FPS. Production WebKit at 4× and the same density with filters disabled reached 48.0–49.1 FPS. Frame generation was disabled in all three configurations.
- Reopening WebKit with the same temporary browser profile reduced the longest interval on the first 1× pass from 323 to 81 ms. Its first pass reached 56.9 FPS. The repeated pass after the restart fell to 51.2 FPS. This trial measures a saved browser profile as a whole, including its Wasm resume data. It does not isolate a WebGPU pipeline cache or prove that the profile improves sustained throughput.
- At 4×, disabling the occlusion blend path or the optional linear mesh specialization left throughput in the production controls' range. Switching the existing shader families to synchronous specialization reached 52.3–53.0 FPS after warming, with approximately 50–51 FPS on the first passes. Preparing specialized pipelines asynchronously for frequently observed shader families reached 46.7–49.0 FPS on the repeated passes. The prototypes remained outside the shipping render path. Previous testing in installed Safari reproduced a GE timeout while compiling specialized variants synchronously. See [the Safari pipeline investigation](2026-12-29-safari-webgpu-pipelines.md).
- Raising the Wasm dispatch ceiling from 32,768 to 131,072 or 262,144 guest cycles cut the number of returns into the scheduler in an instrumented sample. With per-syscall timing removed, the two larger ceilings reached 58.7 and 58.5 FPS after warming, within the variation of the surrounding 1× controls. The shipping ceiling remains 32,768 cycles.

## Verification

- The scratchpad change passed 1,484 unit tests, 14 local server tests and all 749 non-network Wasm integration cases. The native VFPU change passed its focused Wasm unit tests and seven PSP captures with both Wasm and the interpreter. The Wasm gameplay samples generated zero JavaScript dynarec regions and reported zero Wasm failures.
- The 60 FPS target is close at 1× after warming. Sustaining it throughout the sequence at 4× and replicating the throughput in installed Safari are open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
