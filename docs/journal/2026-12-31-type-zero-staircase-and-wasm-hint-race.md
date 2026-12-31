# Profile the Type-0 staircase fight and start available Wasm resume hints earlier

## Reproduction

Continued disc 1 (NPJH50443) beyond the first energy wall in headless WebKit. Completed the staircase encounters and reached the next group near the gate with normal PSP inputs. Kept local checkpoints at VBlank 11846 and in the following encounter. A replay of 300 guest VBlanks from the staircase checkpoint compared both worker layouts and resolution scales with Apple WebGPU, xBRZ and the dedicated Wasm compiler.

| WebKit layout and scale | First restore FPS | Warm FPS | Longest interval first / warm |
| --- | ---: | ---: | ---: |
| Shared, 4× | 24.58 | 28.58 | 182.40 / 45.10 ms |
| Separate, 4× | 18.19 | 22.53 | 264.50 / 73.54 ms |
| Shared, 2× | 26.17 | 28.44 | 179.26 / 42.94 ms |

The 4× shared-worker run advanced at 59.96 guest VBlanks per second when warm. The separate layout advanced at 45.67. Both emitted zero JavaScript dynarec regions and reported zero Wasm failures. In a separate trace, the third interval took 202.52 ms. The interpreter executed approximately 316,000 guest instructions in that interval. The compiler worker emitted 102 batches and the renderer had two measured draw transfers of 22.42 and 18.82 ms. Those activities overlap.

## Change and verification

Portable snapshots carry optional Wasm hints. The player previously waited for the browser-local IndexedDB lookup to finish even when the file's hints were ready. The first usable hint source now starts warmup. A late reply cannot start a second prefetch after the first one has been scheduled. All compiled regions still have to match the restored guest instruction words.

The local lookup finished before file metadata parsing in all four ordinary staircase trials. The cold interval overlapped between builds once the slow first control was excluded. With a 160 ms delay added to the local lookup, the portable requests started after metadata parsing instead of waiting for the local reply. The two delayed controls measured 189.40–189.50 ms for their maximum interval, compared with 175.46–179.66 ms for the candidate. Their time through VBlank 60 fell from 1,177–1,179 to 1,152–1,157 ms. This measures a delayed-storage case on desktop WebKit. It does not show how often the delay occurs on device.

A regression holds the local profile promise while loading a snapshot with an embedded region. Before the change the imported region was not offered until the held read resolved. After the change the test also verifies that a different late local region is not offered. All 63 focused save-state tests passed.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
