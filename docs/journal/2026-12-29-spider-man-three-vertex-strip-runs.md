# Measure bulk index generation for three-vertex strips

## Investigation

The [primitive census](2026-12-29-spider-man-ge-strip-indices.md) found that unindexed three-vertex strips were common in Spider-Man 3 combat. An isolated prototype scanned runs of adjacent three-vertex strips, reserved index space once per run and emitted the same triangle-strip indices and degenerate connectors in bulk. It retained the fetched first PRIM, the GE stall boundary, winding, and the final primitive used by `KEEP_PREVIOUS`.

An exact comparison covered both winding directions, an existing strip, mixed primitive lengths and capacity growth. The generated index buffers matched throughout. Six warm Node samples of 3.2 million strips had medians of 38.68 ms for the current writer and 33.67 ms for grouped runs, with the same index checksum.

## Verification

Two alternating Chromium comparisons replayed the same slot 1 combat input at 4× with xBRZ. All 24 windows presented 126 frames and submitted 378 lists over vblanks 8818–8944. Twenty-three also matched the reference canvas. One control reload had a different final image and was excluded from the timing comparison.

| Comparison | Current first load | Grouped first load | Current reload | Grouped reload |
| --- | ---: | ---: | ---: | ---: |
| Current, grouped, grouped, current | 2,618 ms | 2,561 ms | 2,520 ms | 2,483 ms |
| Grouped, current, current, grouped | 2,560 ms | 2,621 ms | 2,448 ms | 2,484 ms |

The index-writing improvement did not reproduce as a game speedup when launch order was reversed. The timing comparisons ran alongside the Wasm integration suite, and both replay ranges overlapped. The prototype was discarded. Spider-Man 3 remains in the slow category.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
