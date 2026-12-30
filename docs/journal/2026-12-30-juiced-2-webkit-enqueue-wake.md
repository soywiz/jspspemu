# Measure GE request arrival during a Juiced 2 race

## Replay

Restored the first European HIN race at guest vblank 12,495 with the same input sequence in headless WebKit and Chromium. Used dedicated Wasm, compiler and GE workers, 4× WebGPU, xBRZ textures, and no display post-processing. The normal-speed comparison replayed 240 guest vblanks per window. The turbo comparison replayed 300. Every window presented all but one guest vblank and recorded zero JavaScript dynarec compilations and zero Wasm failures.

The normal-speed WebKit controls reached 41.75–42.83 FPS on first restore and 43.51–45.87 FPS on repeat. Their longest repeat vblank intervals were 40.1–43.8 ms. In turbo, WebKit reached 42.51 FPS on first restore and 42.40 FPS on repeat. Chromium reached 49.03 and 52.98 FPS in turbo. The warmed turbo windows spent 606 ms in CPU-side GE enqueues in WebKit and 31 ms in Chromium.

## Request timing and trials

Matched CPU send, GE message arrival, ordered handler entry and CPU acknowledgement by command sequence. The warmed WebKit control median from send to arrival was 1.86–2.00 ms at normal speed and 1.87 ms in turbo. The Chromium turbo median was 0.04 ms. The GE handler started promptly once its port received the message. The time from handler entry to CPU acknowledgement was about 0.04 ms in both engines. These timings include browser and worker scheduling before the port callback.

Sending the existing shared-memory wake on every enqueue before or after the port post gave 44.02 and 44.45 FPS on repeat. The send-to-arrival medians stayed at 1.92 and 2.03 ms. The captured frame matched the controls pixel for pixel in the game area. The existing wake policy stays in place. It addresses [the separate idle-worker delay](2026-12-30-burnout-webkit-ge-wake.md).

A scratch renderer reused word views when comparing the current geometry with cached clipping inputs. Its two matched repeats reached 46.35 and 46.46 FPS against 45.85 and 42.53 FPS in the surrounding controls. Captures matched. First-restore results were 43.28–43.87 FPS, with controls at 43.22–43.36. The change remains experimental until its small improvement over the faster control repeats under a more stable comparison.

The warmed WebKit render path still leaves headroom in draw preparation, render submission, and worker scheduling. Native Safari rates and the exact source of the pre-arrival delay remain unmeasured. Juiced 2 remains in the slow category.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
