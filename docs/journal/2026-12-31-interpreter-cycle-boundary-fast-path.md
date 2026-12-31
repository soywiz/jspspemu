# Avoid idle interpreter cycle boundary calls during Wasm warmup

## Problem

A fresh Driver 76 restore in headless WebKit with the local Wasm profile and artifact stores cleared interpreted 535,427 instructions before its first guest VBlank. Retaining those stores reduced this to 168. The first interval was 183.9 ms with cold stores and 48.7 ms with the cached state. The longest interval with the cached state was 89.2 ms. This route still requires efficient interpretation while fresh Wasm modules are compiled.

## Change

The interpreter advances the guest clock and counts the host slice for every instruction. It now enters the full cycle-boundary handler only when a guest timer is due, the host cycle budget must be checked, or a scalar FPU or VFPU dependency needs to be resolved. This uses the same boundary conditions as the compiled execution path.

## Measurements

A Node loop executed six million live Allegrex instructions per timed sample. Two processes per implementation supplied ten samples each after four warmup passes. The repeat medians were approximately 78.7–79.0 ms with the unconditional check and 75.2–75.7 ms with the guard. The final guest register value matched in all samples.

Alternating fresh headless runs restored the same Driver 76 street checkpoint at 4× and replayed the same 120 guest VBlanks. Each run presented 118 images and recorded zero JavaScript dynarec compilations and zero Wasm failures. In the repeated game crops, fewer than 0.83% of RGB channel values differed in each paired comparison.

| Engine | Longest cold interval, control / guard | Warm FPS, control / guard |
| --- | ---: | ---: |
| WebKit | 155.1–160.3 / 152.6–156.7 ms | 53.4–54.1 / 53.7–54.0 |
| Chromium | 138.3–139.7 / 136.9–138.3 ms | 59.20–59.22 / 59.14–59.18 |

The first-interval improvement is small. This route remains below 60 FPS in WebKit. An initial Chromium run of the separate persistent-cache profiler stopped at an HTTP error on the empty setup page. The alternating browser comparisons used the working loopback game harness.

## Verification

- The interpreter regression fails on the previous unconditional boundary call. It verifies the idle path, the yield and wake when a guest timer becomes due, and expiry of the old FPU branch condition without a host slice deadline.
- The build, 1,814 unit cases, and all 15 web checks passed. Six PSP hardware fixtures passed with both Wasm and the interpreter. They cover branch delay slots, instruction-cache behavior, FPU and VFPU dependencies, VBlank counts, and scheduler wakeups. The full integration runs were still pending when this entry was recorded.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
