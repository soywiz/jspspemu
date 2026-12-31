# Measure smaller Wasm dispatch tables during a WipEout Pulse race

## Investigation

The Wasm dispatcher allocates a WebAssembly function table and a `Uint32Array` of guest PCs for that table. This trial changed the number of slots in both the CPU and compiler worker bundles without changing the address mapping or collision handling. Reducing the slot count from 1,048,576 to 262,144 cuts the guest-PC array from 4 MiB to 1 MiB. A 65,536-slot table reduces this array to 256 KiB. These sizes exclude the host engine's representation of the function table and the rest of the emulator's memory.

## Verification

Replayed the European Moa Therma White checkpoint in a fresh headless macOS WebKit context with the mobile viewport, 2× WebGPU, xBRZ, dedicated Wasm compilation and separate CPU and GE workers. Used the same acceleration and steering input in turbo for 600 guest vblanks. Each run presented 597 images, compiled zero JavaScript regions and reported zero Wasm failures. A full PSP test run was active on the same host, so the timings are exploratory.

| Slots | First FPS | Repeated FPS | Longest first interval | Collision promotions on repeat |
| --- | ---: | ---: | ---: | ---: |
| 1,048,576, first control | 84.51 | 89.13 | 152.82 ms | 0 |
| 262,144 | 83.50 | 90.64 | 138.96 ms | 11,605 |
| 65,536 | 82.29 | 89.96 | 141.56 ms | 41,108 |
| 1,048,576, second control | 84.32 | 89.13 | 154.64 ms | 0 |

A promotion reuses code that was displaced from its table slot. It does not recompile the code. The reduced tables made substantially more promotions. The default table stayed in production because this one race does not establish how the extra host dispatch work affects other games or memory-constrained Safari devices. The physical iPhone was unavailable, so the trial could not measure Safari process memory or reproduce the reported reload.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
