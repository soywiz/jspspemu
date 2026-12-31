# Measure WipEout Pure's GE stall updates and frame submission pacing

## Reproduction

Replayed the European Vineta K grid from vblank 4,283 for 300 guest vblanks in headless Playwright WebKit with Wasm, WebGPU and texture upscaling off. Held acceleration starting at vblank 65. Each browser launch restored the checkpoint twice. The measured windows begin after the restore. The first includes cold execution in the new worker. All passes reported zero JavaScript dynarec compilations and zero Wasm compilation failures.

## Stall transport

| Warm split-worker replay | Native | 4× |
| --- | ---: | ---: |
| Shared updates during decode | 71,830 | 61,101 |
| Shared updates during drawing, including CPU VRAM writes | 29,744 | 40,116 |
| Ordered requests | 3,955 | 4,501 |
| Time in sampled ordered requests | 105 ms across 255 | 119 ms across 294 |
| Presented FPS with counters | 48.31 | 36.17 |

Sampled elapsed times for stall calls selected by the command sequence modulo 16. The mean sampled ordered return took 0.41 ms at native resolution and 0.40 ms at 4×. The shared branches accounted for 96% of requests at both scales. The sequence-based sample can correlate with the game's command pattern and should not be extrapolated to all requests. The [separate VRAM access measurement](2026-12-31-wipeout-pure-rgba-halfword-readback.md) recorded larger scale-dependent waits.

Tried suppressing redundant list scheduling after accepting a forward stall when the same decoder would immediately continue. Two neighboring 4× controls reached 35.77 and 35.97 warm FPS. The two trials reached 36.70 and 36.20. Both trials and controls presented 296 frames. The first-pass interval maxima were 150–154 ms in the trials and 143–150 ms in the controls. The prototype showed no clear improvement and stayed outside production.

## Guest rendering and the shared worker

| 4× repeat | Presented images | Elapsed | Presented FPS |
| --- | ---: | ---: | ---: |
| Split, normal playback | 296 | 8.23–8.27 s | 35.77–35.97 |
| Shared, normal playback with scanout counters | 175 | 5.01 s | 34.92 |
| Split, turbo | 298 | 8.18 s | 36.42 |
| Shared, turbo with scanout counters | 297 | 8.24 s | 36.03 |

The shared normal run counted 176 guest calls that immediately selected a new display address, 21,428 scanout checks and 175 presentations. Its turbo run counted 299 such guest calls and 298 WebGPU presentations. The playback harness observed 297 of those by the final vblank callback. The lower normal presentation count follows the lower number of guest flips.

Presenting immediately on idle guest flips, publishing completed software VRAM writes earlier, passing the upcoming GE state to the renderer, and changing the draw-sync timing classification did not recover the missing normal-playback frames. Deferring scanout checks to idle draws, vblank and immediate flips reduced the warm count from 21,428 to 475 in the replay. The guest still flipped 175 times and the run presented 174 frames at 34.72 FPS. The paired clock-only control armed no flip pacing timer. Disabling that timer or checking for a pending graphics draw when the CPU idles gave similar normal playback. Resetting the host offset on every idle instead yielded 298 presentations but reduced throughput to 27.02 FPS. The change slowed the progression of guest vblanks.

The split workers remain the default for WipEout Pure. Both topologies reach roughly the same 4× presentation throughput in turbo. WipEout Pure remains in the slow category. These tests cover the headless WebKit build and one race segment.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
