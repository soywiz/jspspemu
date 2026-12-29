# Restore growing RGB565 targets on WebGPU at 1×

## Investigation

The first HIN race in Juiced 2 presented 32.23 FPS at 1× and 51.27 FPS at 4× from the same warm save in Chromium. Turbo measured 32.59 and 51.87 FPS. The Wasm backend generated zero JavaScript dynarec regions in either replay.

A separate worker profile at 1× attributed about 1.57 seconds to the synchronous canvas read across 159 presented frames. Reading 27 rows at `0x0416F200` accounted for about 1.27 seconds including the wait for earlier GPU commands. The trace led to `Framebuffer.ensureColorRows` after the scissor of a 256-wide RGB565 effect target expanded beyond row 135. The needed rows overlapped a GPU snapshot, and the renderer used the CPU upload because the early restore was gated to scales above 1×.

At 4× the profile instead spent most of its time around geometry preparation and draw encoding. A fixed-size array for the dynamic WebGPU binding offset produced 52.30–53.85 FPS warm against 50.82–53.05 FPS in the controls. Both variants presented 159 frames per run and matched the final canvas fingerprint. The throughput ranges overlapped.

## Change

Apply the existing growing-row restore at native resolution for narrow RGB565 targets. The same snapshot overlap, row bounds, and Fast-rendering checks apply. The early submission uploads the missing rows before the current draw while preserving the already encoded row region.

## Verification

Two alternating Chromium comparisons replayed guest vblanks 53756–53916 at 1× using Wasm and xBRZ. The warm controls averaged 32.28–32.48 FPS and the GPU restore averaged 52.89–54.44 FPS. Warm p95 frame time fell from 34.2–34.4 ms to 20.2–20.7 ms. Turbo reached 55.21–55.95 FPS with the GPU restore, compared with 32.33–33.27 FPS in the controls. All twelve runs presented 159 frames and had matching final canvas fingerprints, zero JavaScript dynarec regions, and zero Wasm failures.

The old path made 160 synchronous reads from `0x0416F200` per warm replay. The revised path made zero. Both builds still had a long cold interval after restoring this save. The improved race remains below 60 FPS and stays in the slow category. The browser comparison ran alongside the full interpreter suite.

The existing WebGPU restoration regression now exercises the same expanding scissor at both 1× and 2×. The native case first failed with an unexpected framebuffer download. Both scales pass with the change and validate every pixel in the three sampled rows. The standalone framebuffer suite passed all 36 checks.

The production build, all 1,293 unit tests, and all 12 serving tests passed. Eight focused PSP graphics fixtures passed on each of Wasm and the interpreter. They cover RGB565 blending and texture decoding, render-target copies, block transfers, overlapping VRAM, texture planes, raster coverage, and stencil masks.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
