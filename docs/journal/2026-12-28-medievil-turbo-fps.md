# Measure MediEvil Resurrection at 4× in turbo

## Setup

Replayed 455 vblanks from Dan's Crypt, save slot 4, in Chrome on a MacBook M1 Max. Each run used WebGPU at 4× render scale and the same scripted movement and camera turn. Enabled the player's turbo control and checked the worker's fast-forward flag. Ran the usual JavaScript backend and the explicit Wasm backend in alternating order. For each launch, measured a first replay and a second replay after restoring the same state with the code cache still populated.

Counted presented frames against wall time. The peak is the highest rate in a window of 60 emulated vblanks. These runs cover one route.

## Results

| Backend | Cold average FPS | Warm average FPS | Best warm window FPS | Longest cold frame |
|---|---:|---:|---:|---:|
| JavaScript | 65.2 | 82.8–83.9 | 91.5 | 376–403 ms |
| Wasm | 73.7–74.5 | 83.6–85.3 | 93.3 | 240–245 ms |

Wasm generated zero JavaScript regions in both passes. An earlier repeat with the same route measured 78.0–80.2 warm FPS in Wasm and 80.3–83.3 FPS in JavaScript. Those ranges and the repeat above show comparable warm throughput with run-to-run variation. A cold restore still causes a visible pause. The difference between sessions does not isolate the effect of integer emission, which was measured separately in headless mode. [Headless Wasm measurements](2026-12-28-headless-native-wasm.md)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
