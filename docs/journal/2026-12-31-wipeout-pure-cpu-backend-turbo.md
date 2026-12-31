# Compare the WipEout Pure CPU backends in turbo

## Reproduction

After the canvas readback correction, restored the European Vineta K grid checkpoint in headless Playwright WebKit. Each replay advanced 300 guest VBlanks with turbo enabled, native textures, separate GE and CPU workers and acceleration held from VBlank 65. Each backend and scale ran in a new browser session and then repeated the same checkpoint in that session.

| Scale | CPU backend | First FPS | Repeat FPS | Longest first VBlank interval |
| --- | --- | ---: | ---: | ---: |
| 1× | Wasm | 47.91 | 46.67 | 134 ms |
| 1× | JavaScript dynarec | 39.32 | 46.59 | 555 ms |
| 4× | Wasm | 34.84 | 35.70 | 147 ms |
| 4× | JavaScript dynarec | 34.22 | 37.31 | 529 ms |

## Verification

All runs presented 297 or 298 frames. Wasm reported zero JavaScript dynarec compilations and zero Wasm failures. The JavaScript backend compiled about 3,500 regions in the first runs. Wasm reduced the longest initial gap in both pairs, while both backends lost repeat throughput when increasing the render scale. The 4× JavaScript repeat was faster in this sample. The comparison covers one fresh session per backend and scale and does not establish a general repeat-throughput ranking. The game remains below full speed at 4×.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
