# Measure GE status reply latency in Driver 76

## Investigation

An isolated Chrome replay of the European ISO restored slot 4 at guest time 221.783 seconds. The tests used 1920 × 1088 internal rendering, xBRZ texture scaling and the same acceleration input. Sampling the emulator worker showed that synchronous `sceGeListSync(Peek)` held up guest execution. Separate samples on the GE worker identified time spent interpreting display lists and preparing WebGPU draws.

In an 8.07-second replay, the CPU spent 2.42 seconds in 368 status calls that returned `Completed`. For 364 of those calls, 2.40 seconds elapsed between sending the request and entering the GE handler. Their handler time totaled 2.0 ms. The 7,730 calls that returned `Drawing` took 206 ms on the CPU altogether. Direct counters recorded one 33.7 ms CPU display conversion at startup. The next 375 display updates used GPU scanout and spent 1.8 ms total in the CPU display update routine.

A separate 6.28-second trace recorded 297 presented images. The 623 WebGPU submissions took 282 ms of synchronous worker time. The previous-group fences returned by `finishSubmission` took 29 ms to resume in total. All 620 framebuffer readback checks used the synchronous path with no mapped readback. The bulk of the render task time was outside those fence waits. The phase totals include nested calls and must not be added together.

## Verification

- Giving synchronous status calls the same port priority as list enqueue produced 48.8 and 48.4 FPS. The alternating controls produced 48.4 and 50.2 FPS. The change did not improve wall-clock game speed.
- A worker-only prototype grouped consecutive RAM world-matrix commands within the current stall and command limit. Alternating six-second windows produced 47.7 and 48.5 FPS with the prototype and 46.5 and 48.4 FPS with the original dispatch. The guest-clock samples showed the same overlap. Both prototypes were retired.
- The replay reported no runtime dialog. Driver 76 remains in `5. slow`. The sampled costs support examining command decoding and draw preparation before revisiting status transport or frame readback.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
