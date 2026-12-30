# Persist Wasm artifacts during active compilation

## Problem

The Wasm compiler worker restarted its 750 ms IndexedDB write timer every time it received another batch to remember. In Attica, a fresh WebKit process saved a Wasm restore profile with 179 region batches. Closing the browser after the first 16 guest vblanks preserved the profile but left all 179 compiled binaries unavailable. The same result occurred when giving the worker 250 ms of idle time after capture. Reopening emitted the requested Wasm again and resumed play with only part of the profile installed.

Waiting 1.4 seconds after a 120-vblank first run kept the artifacts on the control build. On two subsequent process launches the compiler found all 179 and 185 requested bytecode batches. The longest guest vblank interval went from 340 ms with empty storage to 92 and 84 ms. This isolated the quick-reload regression from the remaining cost of a launch with an already-populated cache.

## Change

Start a 175 ms write window on the first new artifact in each batch. Later results share the current deadline. IndexedDB still writes asynchronously in the compiler worker and applies the existing byte, count and eviction limits.

## Verification

Headless WebKit used Apple WebGPU, dedicated Wasm, 1× rendering, native-size textures, and FSR, FXAA and frame generation disabled. Each fresh browser profile loaded the same European Chains of Olympus checkpoint at guest vblank 45,041, advanced 16 vblanks, and closed as soon as the harness finished the capture. A fresh browser and CPU, GE and compiler workers then reopened the same profile.

| Version on short replay | Stored batches found on reopening | Load request to first vblank | Longest vblank interval after loading |
| --- | ---: | ---: | ---: |
| Control before change | 0 of 179 | 332 ms | 232 ms |
| Fixed build | 179 of 179 | 212 ms | 95 ms |
| Fixed build | 179 of 179 | 203 ms | 93 ms |
| Control after change | 0 of 179 | 324 ms | 210 ms |

A 100 ms scratch write window also preserved the captured binaries. The 175 ms window preserved the same batches while giving the worker more time to group writes. The observations measure guest vblanks, with the checkpoint loading duration included only in the load-to-first-vblank column. They leave the first launch with empty storage and sustained 4× gameplay as separate performance work.

Two longer pairs ran 600 guest vblanks per browser process. The first-pass presentation rates ranged from 52.88 to 53.45 FPS in the controls and 52.65 to 53.30 FPS with the change. Every long reopening had all requested binaries in storage, and the rates were 54.62–54.81 FPS in the controls and 53.96–54.09 FPS with the change. The short-reload improvement applies when the control has yet to persist its binaries. All replays reported zero JavaScript dynarec compilations and zero Wasm failures.

The new browser regression failed on the previous build because continued compilation postponed the first database write. The regression and the existing concurrent retention test passed in headless WebKit and Chromium. The production build, 1,519 unit tests, 14 local server tests and the three selected PSP Wasm fixtures for nested branches, VFPU prefix control and VFPU branch hazards passed.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
