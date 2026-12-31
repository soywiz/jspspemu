# Measure demand region scanning during a cold Type-0 restore

## Reproduction

Restored the disc 1 combat checkpoint at guest vblank 7268 in headless WebKit. Used the current Wasm interpreter partitioning, compiler worker, unified CPU and GE worker, and 4× Apple WebGPU with xBRZ. Each replay advanced 140 guest vblanks with the same combat inputs. The first restore used a fresh context. The repeat reused the same emulator instance.

## Findings

In the instrumented control, scanning demand regions at guest vblank 7270 read 106,706 instruction words in 3,007 calls and took a combined 18.22 ms. The interval ending at the next vblank lasted 220.64 ms. This scan measurement covers region discovery. It excludes execution of the interpreted code, Wasm emission, compilation and GPU work.

A trial cached decoded words in a 32,768-slot table on the CPU worker, with each lookup matching both the guest PC and the currently fetched instruction word. It still read live memory at each scan. At the same vblank it scanned 106,795 words in 3,010 calls and took 19.02 ms. Across the two traced replays, scan times totaled 39.36 ms for the control and 37.84 ms for the trial.

Without instrumentation, alternating cold restores peaked at 217.18 and 219.32 ms for the control and 215.28 and 218.42 ms for the trial. Warm throughput was 28.22–28.61 FPS for the control and 28.23–28.26 FPS for the trial. The controls presented 54 and 57 frames in the cold window. The trial presented 59 and 60. All runs had zero JavaScript CPU recompilations and zero Wasm failures. The short comparison does not establish a repeatable reduction in either the longest cold interval or steady-state frame time. The decode table stays outside production.

## Verification

The full interpreter suite for `dbc97e2f` finished with 1,775 unit cases, 14 server checks, and 834 integration cases passed. The full Wasm run passed its unit and server checks and was still running integration tests when this note was recorded.

## Execution metadata

- Date — 2026-12-31
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
