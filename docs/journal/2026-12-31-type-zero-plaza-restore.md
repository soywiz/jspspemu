# Measure the Type-0 plaza restore on WebKit and Chrome

## Reproduction

Continued the Japanese v1.01 disc 1 (NPJH50443) beyond the staircase, defeated the leader at the gate and reached the next plaza. Kept local checkpoints at the leader fight (VBlank 16513) and the plaza's first tutorial (VBlank 18669). Replayed 710 guest VBlanks from the plaza checkpoint with the same button inputs, the shared CPU/GE worker, the dedicated Wasm compiler, fixed 4× rendering and xBRZ. Used the same Apple WebGPU hardware in both headless browsers.

| Browser | First restore FPS | Warm FPS | Longest guest interval first / warm |
| --- | ---: | ---: | ---: |
| WebKit | 27.38 | 29.83 | 170.86 / 29.44 ms |
| Chrome | 28.38 | 29.82 | 191.61 / 21.59 ms |

The warm runs both advanced at about 60 guest VBlanks per second. Continued play after that interval usually held the game's 30 FPS cadence at 4× in WebKit. Cleared the remaining plaza encounter and kept two further checkpoints, at the subsequent loading screen (VBlank 23109) and during the cutscene (VBlank 23484). The loading-to-cutscene replay had one 116.26 ms interval. All runs recorded zero JavaScript dynarec compilations and zero Wasm failures.

## Investigation

The longest cold interval began just before the third VBlank in both engines. A shorter replay at 1× in WebKit still paused at the same point and reached 322.88 ms on that attempt. The two samples provide no evidence that reducing resolution removes this stall. The instrumented 4× replay recorded a 195.42 ms interval with 101 Wasm emission batches, 107 Wasm compile results, a 30.84 ms guest thread step and two render operations of 27.54 and 17.88 ms. These timings overlap. Of the 9,148 interpreter samples over the 240-VBlank trace, 8,913 came from dispatches whose code was pending. The measurements do not identify a single blocking operation that accounts for the complete interval.

This step established a later replay and did not change emulator code. The comparison used desktop WebKit and did not reach the disc-swap point.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
