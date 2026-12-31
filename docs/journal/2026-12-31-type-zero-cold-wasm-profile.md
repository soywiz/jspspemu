# Measure Type-0's first-fight hitch after the WebKit worker change

## Investigation

Replayed 140 guest vblanks from vblank 7268 in Final Fantasy Type-0 disc 1 on headless WebKit. Used the shared CPU and GE worker from `3b1ea9b4`, the dedicated Wasm compiler worker, Apple WebGPU at 4×, xBRZ and the same attack inputs. The first restore was in a fresh browser context. The repeat restored the same state in the same context and retained the compiled code.

A trace measured a 232.88 ms interval ending at the third guest vblank. During it the CPU sent 125 full 24-region compiler requests covering 20,297 Wasm entry points. The longest observed response from the compiler worker took 10.4 ms and WebGPU's longest observed synchronous render call took 24.1 ms. The two sources of work overlapped. A separate instrumented pass counted 711,134 interpreted guest instructions across the same interval on the first restore and 190 on the repeat. Its added profiling raised the interval to 296.42 ms. The CHD trace recorded no hunk decode of 3 ms or more in the first 300 ms. The API trace recorded no synchronous pipeline creation of 5 ms or more during the longest interval.

## Trials

| Trial | Longest cold interval | Warm FPS |
| --- | ---: | ---: |
| Control, 24 regions per request | 235.04 ms | 28.63 |
| 12 regions | 243.08 ms | 28.25 |
| 48 regions | 227.74 ms | 28.24 |
| 96 regions | 231.54 ms | 28.67 |
| Two compiler workers, two launches | 230.64–240.08 ms | 28.23–29.06 |
| Shorter CPU slices during compilation | 234.40 ms | 28.24 |
| Native resolution | 237.38 ms | 28.71 |

Each trial advanced all 140 guest vblanks and reported zero JavaScript recompilations and zero Wasm failures. Texture scaling, presentation settings and input remained fixed. The trials did not establish a repeatable reduction in the cold hitch. The production compiler configuration stayed unchanged. The next comparison needs to account for the amount of interpreted work before useful compiled entries arrive and preserve guest timing across delay slots and interrupts.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
