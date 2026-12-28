# Keep grouped VRAM word stores in compiled Wasm

## Problem

The shared worker dynarec grouped adjacent word accesses under one RAM bounds check. Its non-RAM branch sent all stores to JavaScript. The browser's isolated Dan’s Crypt replay still made 5.38 million Wasm store imports over 455 guest vblanks after the [individual word store improvement](2026-12-28-medievil-wasm-vram-stores.md). Sampling found about half could already use the worker's direct-store guard. Most of the other word stores targeted discontinuous addresses.

## Change

Apply the existing word-store guard to the stores in a grouped run. Keep the original address for the bus fallback and test the current GE ownership flag for every store. A later bus operation publishes the exact earlier dirty span before it reads or changes ownership.

Avoiding the mapped-range calculation for unpermuted eDRAM banks was tested separately in the GE worker. It reduced uncapped warm throughput from 69.41–71.13 to 68.24–68.36 FPS in the paired runs. That experiment was reverted.

## Verification

The worker regression checks grouped integer and FPU stores, a bus read that claims the page, the dirty span visible at that boundary, and the required bus fallback afterward. The regression initially failed with four bus stores and passed with only the final bus store. All 62 focused Wasm unit tests passed.

Repeated the same MediEvil Resurrection checkpoint and analog inputs in Chrome at 4× with fast-forward enabled to expose render headroom. The CPU worker was the only changed bundle. Both sets of runs completed 455 guest vblanks.

| Chrome run | Previous | With grouped VRAM stores |
| --- | ---: | ---: |
| Uncapped, cold | 67.08–67.28 FPS | 69.12–69.58 FPS |
| Uncapped, after warmup | 77.28–78.16 FPS | 80.57–81.47 FPS |

This replay exercises one area. Cold compilation and cross-title verification remain open.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
