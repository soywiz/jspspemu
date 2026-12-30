# Restore and profile the first HIN race in Juiced 2

## Reproduction

Booted the European retail image on `f3ffe1a5` in an isolated headless Chrome session. Created a local pilot, entered Career, confirmed the HIN track preview and accepted the fictional pre-race offer. The game reached lap one in San Francisco. Saved `juiced-fresh-qa-race.state` in the ignored local QA cache at guest vblank 12,495, with the player driving at 153 km/h. The older intro checkpoint stayed on the blue car presentation across 3,301 vblanks in turbo. On the fresh route, the offer appeared after switching to normal speed. The runs do not isolate the effect of turbo from the effect of restoring a state.

Each performance replay used this one new checkpoint and advanced 360 guest vblanks. Held Cross throughout and supplied analog horizontal values of −0.65 at vblanks 28–82, +0.30 at 85–105, −0.40 at 139–181 and +0.45 at 255–298. Used dedicated emulator, compiler and GE workers, DPR 1 and no display post-processing. The 4× configurations below use xBRZ. The native run uses the same texture setting, with no texture reconstruction required at native size.

| Browser and backend | First restore FPS | Repeat FPS | Repeat p95 | Longest first / repeat interval |
| --- | ---: | ---: | ---: | ---: |
| WebKit 4×, Wasm | 38.24 | 39.38 | 34.60 ms | 242.98 / 48.44 ms |
| Chrome 4×, Wasm | 46.97 | 50.25 | 22.65 ms | 269.68 / 51.21 ms |
| WebKit 1×, Wasm | 39.25 | 42.81 | 29.36 ms | 218.16 / 45.58 ms |
| WebKit 4× turbo, Wasm | 42.16 | 43.90 | 27.94 ms | 199.20 / 39.86 ms |
| WebKit 4×, JavaScript | 38.18 | 44.16 | 30.62 ms | 1,047.44 / 46.06 ms |

## Findings

The race is heavier than the [intro replay](2026-12-30-juiced-2-resident-filter-row.md). Lowering resolution and removing texture reconstruction yielded only small steady gains in this scene. In a separate 240-vblank 4× comparison, disabling xBRZ reached 44.43 FPS warm and a nearby xBRZ replay reached 45.51 FPS. The latter had dispatch instrumentation and the timings give no repeatable xBRZ effect.

The 360-vblank WebKit traces recorded about 1.25 million batch preparations and 1.17 million encoded draws across the cold and repeated passes. Sampled time within `drawOptimized` was approximately 9.89 s. Its nested costs included `Commands.draw` at 2.64 s, clipping at 1.33 s, texture planes at 1.21 s and byte comparisons at 0.98 s. The times overlap. Draw-sync waits exceeded the 1 ms capture threshold 719 times and totalled 9.31 s of host time. Awaited submission fences above that threshold totalled about 10 ms. Those waits can overlap graphics preparation. One guest-mandated framebuffer download occurred. A 198.6 ms CPU mailbox wait coincided with the 238.6 ms frame at vblank 285 in the first WebKit pass. The instrumented replay recorded a 52.3 ms interval there and did not reproduce the long mailbox wait.

On an independent 240-vblank Wasm profile, the CPU interpreted 936,523 instructions during the cold replay, with 806,093 by the second vblank. Among samples taken every 64 instructions, 14,347 of 14,634 hit an entry awaiting compilation. The repeated pass interpreted 18,696 instructions over the same route. Every Wasm replay executed zero JavaScript dynarec regions and reported zero Wasm failures. The separately selected JavaScript backend reduced steady time in its one WebKit run and had a 1.05-second first-restore interval. A same-process repeat with Wasm compilation instrumentation retained 45.51 FPS at 4×. More paired comparisons are needed to separate a warm backend difference from variation across launches.

## Renderer trials

A patch that reused the texture-plane vertex array and calculated projected coordinates directly reached 44.75–47.21 FPS warm in three 240-vblank passes. Nearby controls ranged from 44.40 to 44.89 FPS and the cold ranges overlapped. Reusing the WebGPU dynamic-offset array reached 45.00–45.06 FPS warm, against 44.70 FPS in the nearby control. All compared warm captures matched bit for bit in the game area. The isolated trials stayed in the diagnostics because their gains were small and changed between launches. [WebGPU dynamic offsets](https://developer.mozilla.org/en-US/docs/Web/API/GPURenderPassEncoder/setBindGroup)

The measurements verify that fresh boot and a numbered state reach drivable gameplay in Chrome and headless WebKit. The 4× WebKit race remains below 60 FPS. This step did not measure installed Safari.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
