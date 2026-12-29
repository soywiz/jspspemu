# Measure native Wasm compilation on the first Infected frame

## Investigation

After [retaining the resume cache misses](2026-12-29-infected-wasm-resume-cache-coverage.md), the first street checkpoint still had a long interval between its first two vblanks. In isolated headless Chromium at 4×, instrumented the time inside the Wasm dispatcher and guest thread steps. Each run restored the same checkpoint and displayed 119 images in 120 guest vblanks with zero JavaScript regions. The full integration suite ran concurrently on the host. Alternate controls surrounded the eager trials, and all test profiles were copied from the same warmed save before launching the browser.

| Path | Time inside Wasm dispatcher in the second interval | Total guest thread execution in the interval | Longest vblank interval | Full replay |
| --- | ---: | ---: | ---: | ---: |
| Chromium defaults, two controls | 61.1–62.3 ms | 70.4–71.3 ms | 76.3–77.2 ms | 2,053 ms |
| Chromium with lazy Wasm compilation disabled, two runs | 11.5–11.9 ms | 19.3–23.4 ms | 71.0–74.9 ms | 2,049–2,052 ms |
| Warm Wasm blocks after posting from the compiler worker, two runs | 11.6–12.0 ms | 19.3–24.6 ms | 75.8–85.0 ms | 2,054–2,064 ms |

For the worker trial, installed each optional resume module in a private WebAssembly memory and table in the compiler worker. Called each installed table entry with a zero-cycle budget. The guard returned the original guest PC and the stop result without entering the guest body. The compiler posted the module before this work and cleared each scratch table entry after the call. The same renderer process ran the restored module substantially faster inside the dispatcher. The time between vblanks remained high while less time was spent inside guest thread execution.

Two further eager traces measured 47.8 and 59.3 ms from posting `drawSync` to receiving the GE worker's reply in the second interval. In the 59 ms trace, 22 calls to `createRenderPipeline` took 0.38 ms in total and 11 calls to `queue.submit` took 0.13 ms. Those synchronous timings leave queue execution and scheduler delays open. A separate trace had a 0.25 ms GE wait and a longer CPU thread interval, so the two GE-dominated runs do not describe every cold replay.

An initial scratch server served bundles with different build identifiers. In those runs the emulator rejected the dedicated compiler and generated blocks locally. The experiments in the table all used the dedicated compiler worker. The compiler worker probe and Chromium flag remained local diagnostics.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
