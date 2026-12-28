# Measure Type-0 cold compilation and GE stall exchange

## Reproduction

Restored disc 1 slot 2 at guest vblank 35318 using the dedicated Wasm backend and WebGPU at 4× with xBRZ textures. A fresh launch initially took 8.132 s to advance 257 vblanks and had a 3.005 s gap. The next warm replay took 4.473 s. It presented 126 frames, consistent with the guest game updating its display at about 30 FPS.

A separate trace isolated the first ten vblanks after the restore. Restoring the saved display took 10 ms cold and 7 ms warm. The largest cold gap in this trace was 340 ms between the second and third vblanks, compared with 83 ms warm. The CPU worker submitted approximately 11,243 entries by vblank ten in the cold run and three in the warm run. The GPU worker spent much of this window idle. The longer gap from the first launch did not recur in the controlled replays.

## Compiler workers

Tested an additional compiler worker and then two additional workers. When requests overlapped, the client assigned new work to the worker with the fewest outstanding requests. Each run used a fresh CPU worker for the cold sample, restored the same state and drove 257 vblanks. It then restored again in the same workers for the warm sample.

| Compiler workers | Cold replay | Warm replay |
| --- | ---: | ---: |
| One, two controls | 4.990–5.017 s | 4.377–4.387 s |
| Two | 4.965 s | 4.394 s |
| Three | 5.059 s | 4.391 s |

Each run presented 126 frames, generated zero JavaScript regions and showed no error dialog. Two workers shaved at most 52 ms off this cold window. Three workers increased elapsed time. The existing worker count stays in production.

Two separate traces over the first 12 resumed vblanks measured 283–289 ms for the longest cold interval and 62–75 ms warm. By then the cold compiler worker had emitted about 11,240 entries and returned 146–147 modules. It spent 153–155 ms emitting blocks, 31–33 ms assembling modules, and 10–11 ms decoding the region snapshots. The cumulative time from submitting binary modules to receiving the engine's results was 737–750 ms. Those requests overlap, so that total does not represent time spent waiting on the CPU worker.

| Regions per request | First 12 vblanks | Longest cold interval | Modules returned |
| --- | ---: | ---: | ---: |
| 24, control | 541–580 ms | 278–301 ms | 143–148 |
| 8 | 560–569 ms | 288–300 ms | 260–262 |
| 48 | 551–572 ms | 286–298 ms | 127–131 |
| 96 | 577 ms | 304–306 ms | 123–124 |

I kept the existing limit of 24. A headless follow-up emitted 9,216 mixed scalar and VFPU entries per run. Caching one-byte immediate encodings changed synchronous submission from 118–123 ms in the initial control to 117–122 ms in the trial. Caching local register byte sequences as well produced 121–123 ms. A later control coincided with other integration work and ran substantially slower, so it was not used for comparison. Neither encoding cache was adopted.

## GE stall exchange

The warm GPU-worker sample attributed 316 ms to polling for the next stall address. Verified whether shortening that poll improved the same 257-vblank replay. The full poll accepted about 90,600 updates per warm replay without a new port command. The smaller budgets made the worker miss many more offers and spent more time on port traffic.

| Worker poll | Warm replay | Shared updates accepted | Missed offers |
| --- | ---: | ---: | ---: |
| Existing 8,192 iterations, two controls | 4.390–4.403 s | 90,557–90,591 | 814–852 |
| 1,024 iterations | 5.305 s | 54,171 | 37,776 |
| Poll only when the target list is currently stalled | 6.347 s | 6,534 | 85,026 |
| Close immediately | 6.371 s | 8,032 | 83,529 |

The protocol retains its polling behavior. These probes measured the whole replay and the frequency of shared exchange. They did not change PSP list status rules or interrupt ordering.

## Scaled texture planes

A warm sample counted 210,345 triangles using texture planes at 4×. All of them used a single texture level. Tested eliding their unused coverage coefficients and packing four rows instead of seven per buffered triangle. The last displayed image matched across the eight control and trial runs, and each presented 126 frames.

| Variant | Warm at normal speed | Warm in turbo |
| --- | ---: | ---: |
| Existing texture planes | 4.368–4.382 s | 3.996–4.139 s |
| Compact single-level planes | 4.356–4.383 s | 4.330–4.379 s |

The compact record did not improve normal playback and slowed both unprofiled turbo runs. The production record stays unchanged. Two earlier probes cached the GE interpolation reciprocal coefficients and also the viewport grid scale. Their warm times of 4.382–4.386 s fell within 32 ms of the 4.393–4.414 s controls, with no repeatable cold gain. Those probes also stayed outside production.

## Opcode dispatch

Tested shifting each masked opcode down to its lowest active bit before generating the decoder switch. The dense cases give V8 a choice of emitting a jump table. Headless loops ran four million guest instructions with Wasm compilation held pending. The scalar loops took 43.8–46.2 ms in the control and 43.3–45.3 ms in the trial. The VFPU sine loop had a similar range in both builds.

The browser comparison applied the same decoder to the CPU and compiler workers. The two cold controls took 4.921 and 5.031 s. The trials took 4.920 and 5.008 s. The early stalls overlapped at 277–294 ms, and the final warm pixels matched. The decoder stays unchanged.

Disc 1 remains in `5. slow` while the cold encounter runs below real time. Across these trials, additional compiler workers, a denser opcode switch, shorter GE polling, and smaller texture-plane records did not reliably reduce the cold stall.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
