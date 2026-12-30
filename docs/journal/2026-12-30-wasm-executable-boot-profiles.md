# Reuse local Wasm profiles when booting a PSP executable

## Investigation

The European Juiced 2 disc interpreted millions of instructions across its first 240 guest vblanks in WebKit. The same browser reopening the game still did this work. Existing Wasm profiles apply when restoring numbered save states, so a normal disc boot could not reuse its previously visited regions.

Two narrower trials preceded the boot comparison. In the first HIN race, signaling compiler replies through shared memory reduced aggregate message delivery time from 450–646 ms to 160–313 ms over approximately 300 replies. The longest cold interval measured 343–348 ms with those early wakeups and 251–316 ms in the controls. A shorter main-RAM instruction fetch measured 5.3–5.4 ms per eight million warm fetches in a synthetic WebKit loop, down from 8.2–8.3 ms. It saved less than one millisecond at the observed first-frame instruction counts. The Juiced 2 and MediEvil replays did not establish a cross-engine improvement in frame pacing. Both trials remained in the diagnostics.

## Change

Associate normal boots with a separate local profile keyed by the executable identity. Reuse the existing Wasm compiler worker, IndexedDB artifact cache, and guest-word validation before installing compiled code. The worker starts compiling asynchronously alongside execution. Boot capture includes a bounded interval between guest vblanks 8 and 32. The original follow-up windows began at vblank 32 and left the largest early compilation burst uncovered in the Juiced 2 prototype. Store up to four boot profiles in their own eviction order. Stopping the game or restoring a state cancels its pending startup work.

## Verification

Replayed the first 240 guest vblanks of the European disc in headless WebKit and Chromium using 4× WebGPU, xBRZ, dedicated emulation and compilation workers, and muted output. Each repeated launch used the same local game data as its initial launch. One additional pair closed WebKit completely and reopened its temporary browser profile. These measurements cover boot and intro.

| Engine and launch | Fallback interpreter steps | Longest interval before vblank 32 | Longest interval overall |
| --- | ---: | ---: | ---: |
| WebKit, repeat without boot profile, two runs | 8.89–10.24 million | 126.5–135.8 ms | 126.5–135.8 ms |
| WebKit, repeat with boot profile, two runs | 354,985–355,232 | 80.5–81.5 ms | 116.0–117.4 ms |
| WebKit, full process restart with boot profile | 349,719 | 65.0 ms | 113.7 ms |
| Chromium, repeat without boot profile | 2.88 million | 62.2 ms | 118.2 ms |
| Chromium, repeat with boot profile | 118,614 | 71.0 ms | 119.2 ms |

The WebKit process-restart pair began with 9.41 million interpreted steps, a 112.2 ms early peak and a 112.2 ms overall peak when it had no profile. The profile removed most of the interpreted work, while later intervals remained. A second WebKit process-restart pair with the European MediEvil disc went from 2.37 to 2.06 million interpreted steps and 98.3 to 108.4 ms overall. All the replays executed zero JavaScript dynarec compilations and reported zero Wasm failures. Standalone Safari and sustained racing at 60 FPS remain open.

The unit regression failed on the previous build because vblank 8 had no capture handler. It now covers the early window, replay submission, cancellation and removal of the window from local storage.

The production build passed. Both automated runs passed 1,714 unit tests and 14 server checks. The four PSP captures for instruction cache, VFPU prefixes, branch delay slots, and vblank wakeups passed on Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
