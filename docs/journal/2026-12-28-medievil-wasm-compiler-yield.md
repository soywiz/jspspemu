# Yield the browser task sooner while the Wasm compiler is working

## Problem

The compiler worker can finish a module while the CPU worker is still interpreting guest instructions. The CPU worker links incoming modules after it returns to the host event queue. Earlier trials measured [the cold code cache cost](2026-12-28-medievil-wasm-thread-resume.md) and found too few useful extra entry points at PSP thread waits.

## Change

When the external Wasm compiler has queued or in-flight work, the PSP thread scheduler uses a 2 ms budget for its host task between thread steps. The normal host budget is 8 ms. The CPU still checks its normal per-thread deadline and selects PSP threads using the same guest priorities and clock. The earlier host yield gives module replies a chance to enter the CPU worker before the next task continues interpreting.

## Verification

Restored slots 4 and 5 in fresh Chrome workers with WebGPU at 4×, xBRZ textures and normal playback. Triggered the restore at boot vblank 150 and repeated the same input up to vblank 120 after restore. Alternated three fresh launches per scene and variant. Each measurement counted 118 presentations, zero generated JavaScript regions and no error dialog.

| Scene and build | Load request through vblank 120 | First resumed vblank through vblank 120 | Longest cold interval |
| --- | ---: | ---: | ---: |
| Dan's Crypt, control | 2.667–2.707 s | 2.243–2.256 s | 118 ms |
| Dan's Crypt, earlier yield | 2.502–2.517 s | 2.179–2.182 s | 116–117 ms |
| Graveyard, control | 2.497–2.574 s | 2.260–2.277 s | 225–236 ms |
| Graveyard, earlier yield | 2.419–2.443 s | 2.244–2.262 s | 220–233 ms |

With warm code, Dan's Crypt took 2.086–2.091 s in the control and 2.052–2.059 s with the earlier yield. Both Graveyard ranges were 1.986–1.987 s. The cold Crypt submitted 224–227 compiler requests, up from 194–197. The change improves cold playback in the Crypt and reduces time through the restore in both scenes. The Graveyard still has a substantial early stall.

An alternating compatibility replay in Resistance: Retribution used the Rotterdam checkpoint for 180 vblanks at 4× and presented 177 frames each time. The cold window was 4.836–5.007 s in the controls and 4.800–4.952 s with the earlier yield. The warm window was 4.072–4.099 s and 4.096–4.185 s, respectively. Both sets overlap, with a higher warm sample in the trial. No JavaScript CPU regions were generated.

The integrated production build passed all 1,205 unit tests and 12 serving tests. Six focused PSP cases passed with both Wasm and the interpreter, including scheduling, dispatch, mutex handoff, callbacks and exact VFPU operations. The Sprite Sample rendered in Chrome with the CPU, GE and Wasm compiler workers from the same build.

## Investigation notes

- Shortening each CPU thread's deadline as well as the outer host task brought the Crypt's cold window to 2.155 s in a single trial. That sample presented 117 frames, one fewer than the controls. The measurements used the existing CPU deadline for the production change.
- The new scheduler regression advances a controlled host clock and checks the number of thread steps the task takes while the compiler is pending and after it becomes idle. The earlier scheduler fails that case while work is pending. A separate worker regression checks the queued, in-flight and idle states around compilation and code invalidation.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
