# Resolve bounding-box vertices and indices through VRAM mirrors

## Problem and change

The GE bounding-box command still created a contiguous view of the remaining VRAM from the first translated address. A mirrored box wholly outside the viewing volume picked up zeros from the wrong physical location and passed the visibility test, so the display list skipped its conditional jump. The index stream could cross the same boundary independently.

Use the GE bus reader for VRAM index streams and gather the referenced VRAM vertex range through the same bounded read as an ordinary primitive. Main RAM keeps its existing bounding-box view and cache behavior. The list still advances the original vertex or index address by the submitted count.

PPSSPP feeds the vertex and index streams to its bounding-box test. Jpcsp resolves each referenced vertex before submitting groups of eight and takes the conditional jump when the test rejects the box. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUCommon.cpp#L1495-L1552) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L3688-L3741)

## Verification

- The display-list regression distinguishes visible and invisible boxes with and without indices. Before the fix, the invisible unindexed box was marked visible. All four cases passed with the change. The Chrome probe independently observed the two unindexed results change from `[true, true]` to `[true, false]`.
- The build, 1,853 unit cases and 15 server checks passed. The hardware fixtures for bounding-box counts, clipping planes, vertex addresses, and viewport settings passed with Wasm and with the interpreter.

## Midnight Club L.A. Remix scale comparison

After the preceding byte-range fix on `70290a06`, restored the same quick-race checkpoint in fresh Chrome contexts and replayed 600 VBlanks at normal speed with xBRZ and split workers. Each launch immediately repeated the same replay. Wasm compilation occurred on demand, with zero JavaScript dynarec compilations and zero Wasm failures in all six runs.

| Render scale | First replay | Repeat | Longest first-replay interval |
| --- | ---: | ---: | ---: |
| 4× | 49.62 FPS | 53.98 FPS | 147.00 ms |
| 2× | 50.67 FPS | 52.88 FPS | 144.76 ms |
| 1× | 50.96 FPS | 53.57 FPS | 151.92 ms |

The repeat stayed below 55 FPS at every scale. The similar results at 1× and 4× put per-frame work beyond pixel coverage on the critical path for this race.

A packaged replay with the bounding-box fix at 4× reached 49.89 FPS on the first pass and 54.48 FPS on repeat. Its longest intervals were 147.19 and 23.53 ms, respectively. Both passes recorded zero JavaScript dynarec compilations and zero Wasm failures.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
