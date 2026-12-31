# Profile display-list updates during a WipEout Pulse race

## Reproduction

Restored the European Moa Therma White starting grid (`UCES00465`, guest vblank 5,461) in headless macOS WebKit. Used the mobile viewport, 2× Apple WebGPU, xBRZ, dedicated Wasm compilation and separate CPU and GE workers. Post-processing was off. Replayed the same acceleration and steering input in turbo for each comparison.

## Findings

A 360-vblank trace retired 495,247 interpreted instructions on first restore and 10,093 on repeat. Nearly all sampled fallback instructions on first restore belonged to pending Wasm regions. The repeat presented 357 frames at 84.41 FPS, with a longest vblank interval of 17.58 ms. The first restore recorded a 192.60 ms interval and presented about 72 FPS overall. These timings include profiling overhead.

A separate pass traced the routes used by 150,277 updates to the GE's display-list stall address. During its repeat, the shared decoding register accepted 133,776 updates and the shared render register accepted 14,912. The remaining 1,589 used the ordered port and spent 782 ms waiting for worker replies. The bulk of the game's stall-address updates already bypass the ordered port. The instrumented timing does not estimate the cost on a physical iPhone.

## Experiment

In uninstrumented timing passes, we extended only the WebKit deadline for each batch of stall updates. Each run advanced 600 guest vblanks and presented 597 images, with zero generated JavaScript regions and zero Wasm failures.

| Deadline | First FPS | Repeated FPS | Longest first vblank interval | Repeated p95 vblank interval |
| --- | ---: | ---: | ---: | ---: |
| 1 ms, first control | 86.73 | 91.74 | 137.44 ms | 13.56 ms |
| 3 ms | 87.91 | 93.30 | 135.14 ms | 12.96 ms |
| 6 ms | 86.89 | 94.01 | 135.02 ms | 13.08 ms |
| 1 ms, second control | 85.49 | 93.38 | 137.94 ms | 13.06 ms |

The 1 ms deadline stayed in production. The warmed changes were within the variation between controls, and the longer deadline could leave other GE requests waiting. The roughly 135 ms first-use hitch remains. The iPhone was unavailable over USB, so these runs leave the previously observed physical-device slowdown and reload unresolved.

## Normal-speed recheck

Replayed the same 600 vblanks after the [Wasm compilation failure fix](2026-12-31-wasm-compilation-failure.md), with turbo off and the standard dispatch table. The first 1× and 2× replays averaged 57.64 and 57.81 FPS, with maximum vblank intervals of 154.84 and 133.76 ms. The repeats reached 59.73 and 59.75 FPS, with maximum intervals of 21.20 and 27.02 ms. Both repeats presented 598 frames in about ten seconds. These results cover desktop WebKit with a mobile viewport and the Apple GPU on the Mac.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
