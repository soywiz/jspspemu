# Measure current Silent Hill frame pacing and test exact filter arithmetic

## Reproduction

Replayed 600 guest vblanks from the European Silent Hill Shattered Memories street checkpoint at vblank 28,651 on `9fcd5d9b`. Both headless browsers used WebGPU at 4×, xBRZ, dedicated CPU, GE and Wasm compiler workers, and presentation filters off. Each run used the same analog inputs and presented 597 images. The macOS shader cache was uncontrolled. The PSP Wasm integration suite was also running on the machine.

| Browser and mode | First FPS | Repeat FPS | Longest first / repeat interval |
| --- | ---: | ---: | ---: |
| WebKit, normal | 56.45 | 58.30 | 115 / 30 ms |
| Chromium, normal | 55.10 | 59.70 | 568 / 32 ms |
| WebKit, turbo | 56.04 | 58.10 | 129 / 32 ms |
| Chromium, turbo | 66.47 | 69.29 | 137 / 33 ms |

These are paired replays of one checkpoint. A 420-vblank WebKit trace reproduced the first two long intervals (97 and 111 ms). Relative to the trace's start, Wasm emission and compilation were active across both intervals. The GE transfers of 14, 78 and 288 draw batches took 17, 15 and 23 ms during the second interval, with a 17 ms GE queue completion wait overlapping the end. During roughly 3.3 seconds of the warm replay the median timed GE submission wait was 4 ms. That sample includes waits longer than 1 ms. The CPU and GPU intervals overlap, and their sums cannot identify one owner of the startup delay.

## Graphics trace

In turbo, 4× with native textures averaged 58.28 repeat FPS in WebKit. Lowering the entire render resolution to 1× with the original texture setting reached 85.85 FPS. That setting changes GE rendering, readback and presentation size together.

A separate GPU timestamp trace at 4× ranked the same two GE color targets first in both browsers. They accounted for 381 of 409 sampled geometry milliseconds in WebKit and 438 of 456 in Chromium. WebKit recorded 25 ms for snapshot packing. During the sample, a presentation render pass averaged 1.04 ms in WebKit and 0.13 ms in Chromium. The timestamp instrumentation added mapping work and reduced warm WebKit throughput to 54.16 FPS. The trace sampled one in eight encoders and did not measure browser composition. A trace at 1× sampled different draw groups, so raw GPU-time sums from the two scales are not directly comparable.

A turbo trial forced the canvas to `rgba8unorm` at the same size to replace the presentation render pass with a GPU copy. It reached 56.46 FPS on first restore and 56.18 FPS on repeat. Its neighboring control reached 56.22 and 56.28 FPS. Both capture pairs matched exactly. The repeat included a spike of about 205 ms on both builds. The canvas format override stayed in the benchmark.

## Filter trials

The shader trial packed alternate RGBA8 channels into two integer lanes. A second trial used a floating-point fused multiply-add with exact binary weights. Both kept four fractional bits and the truncation after each axis. A standalone output comparison ran each trial against the existing repeating xBRZ sampler on both browsers, with four texture shapes and six UV mappings per shape. Each trial matched all 42,408 pixels per browser. The initial local probe called the previous five-argument signature and failed WGSL compilation. Supplying the current base coordinate fixed the probe.

| WebKit at 4×, xBRZ | First FPS | Repeated FPS |
| --- | ---: | ---: |
| 600-vblank control | 55.93 | 56.45–57.75 |
| 600-vblank packed integer, two launches | 55.83–56.18 | 55.85–58.07 |
| 480-vblank control | 56.17 | 58.39–58.42 |
| 480-vblank fused multiply-add | 55.87 | 56.60–58.44 |

Three warm packed-integer captures matched their corresponding control. Other cold and warm captures showed different snow and noise at the same camera. The gameplay captures alone cannot establish equivalence. The isolated sampler comparison covers exact output for its chosen textures and coordinates. Throughput did not improve consistently, so neither trial entered production.

No replay generated JavaScript dynarec output or reported Wasm compilation failures. Installed Safari, a fresh device GPU cache, and later levels remain unverified. Silent Hill stays in `5. slow`.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Exact model Unavailable (not exposed by runtime)
