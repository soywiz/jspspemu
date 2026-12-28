# Compare reusable WebGPU draw views in Spider-Man 3

## Investigation

Each WebGPU draw passed an array containing its dynamic uniform offset. The renderer also constructed a byte view for each upload, even when the vertex source was already a byte view. The prototypes reused an ordinary offset array, used the `Uint32Array` overload for a single offset, and reused an existing vertex byte view.

## Verification

Chromium replayed vblanks 8818–8944 at 4× and xBRZ from the same combat checkpoint. The first comparison used eight alternating launches, with two windows per launch. The reference was 378 enqueues, 156 presentations including lead-in, and matching final pixels.

| Draw path | First-load median | Second-load median |
| --- | ---: | ---: |
| Current path | 2,682 ms | 2,462 ms |
| Reused ordinary offset array | 2,682 ms | 2,447 ms |
| Reused typed offset | 2,628 ms | 2,344 ms |
| Reused vertex byte view | 2,613 ms | 2,347 ms |

One second load with the ordinary array and one with the vertex view produced fewer presentations and were excluded. All 14 included windows matched the reference. The typed offset and vertex view appeared faster, so a second series changed the order and measured the combination as well.

The 12-launch repeat produced 20 matching windows out of 24. Two control windows and one each from the vertex-only and combined variants had different captures or fewer presentations. The matched second-load median was 2,440 ms for the control, 2,471 ms for the typed offset, 2,533 ms for the vertex view, and 2,439 ms for both. The typed offset reduced the median enqueue wait from 500 to 485 ms in this repeat. Its first-load and second-load totals both increased, and the combined path matched the control's second-load total. The renderer retains the existing bindings and upload view handling.

A third comparison alternated all paths inside one already loaded worker to reduce launch-to-launch variation. It omitted the first load and one control reload with fewer enqueues and presentations. All 11 other reloads reproduced the reference. The matched medians were 2,476 ms for the control, 2,531 ms for the typed offset, 2,579 ms for the vertex view, and 2,556 ms for both. Sharing the worker and its warmed code did not recover the advantage from the first series.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
