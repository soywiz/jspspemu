# Measure the remaining Midnight Club race cost across split workers

## Method

Rebuilt `ab786988` and verified the revision in the browser bundle. Replayed the local European Los Angeles Quick Race checkpoint in Chrome with split WebGPU and ordinary demand-driven Wasm. Used native textures and fast-forward to keep nearly every presentation. Recorded a small set of events on either side of the CPU-to-GE mailbox using the respective worker time origins. The 1× and 4× comparisons each advanced 480 VBlanks. Each recorded 478 presentations and matched 415 complete post-startup VBlank intervals to one successful enqueue and draw sync.

The diagnostic initially captured the CPU reply timestamp using the wrong local identifier in the bundled source. The event still recorded once per reply. Matched the timestamp to the only reply in each VBlank interval, after the corresponding GE response and before the following VBlank. Both streams had one reply for each recorded draw wait. A second 360-VBlank 4× capture added draw-job boundaries and CPU VRAM requests. It matched 295 post-startup intervals. These changes stayed in temporary diagnostic bundles.

## Findings

| Median time per matched VBlank interval | 1× | 4× |
| --- | ---: | ---: |
| CPU enqueue request to the GE handler | 0.03 ms | 0.03 ms |
| GE enqueue handler to draw-sync reply | 12.04 ms | 12.20 ms |
| GE draw-sync reply to the CPU handler | 0.02 ms | 0.03 ms |
| CPU receives the draw reply to the next VBlank | 9.48 ms | 9.45 ms |
| VBlank interval | 22.84 ms | 23.14 ms |

The 1× and 4× replays presented at 42.04 and 41.65 FPS respectively. The second 4× trace presented at 41.38 FPS. Its median frame contained 12 draw jobs and 1,704 batches. It spent 8.34 ms inside the draw jobs, out of 12.05 ms from the GE enqueue handler to its wait reply. The median single VRAM request took 1.25 ms inside that same phase. About 9.53 ms remained after the CPU received the reply. All three replays compiled zero JavaScript dynarec regions and reported zero Wasm failures.

The 55 FPS target allows about 18.18 ms per frame. The main measured costs to reduce are the work within the GE draw jobs and the time after the CPU receives draw completion. The timings are wall-clock intervals, including asynchronous GPU operations where they occur. They cover one race and do not establish GPU execution time by themselves.

A sample of 56,275 adjacent batch pairs found 16,691 with the same primitive type, base texture offsets, palette offsets, and decoded registers after excluding command-address and primitive-count fields. Of those, 14,042 were short projected line-strip pairs. This suggested testing render-side line batching. The metadata sample omitted additional ownership checks, so the counts describe optimization candidates.

## CI

The build and all six integration shards passed on `ab786988`, including the focused Wasm smoke in the first shard. [GitHub Actions](https://github.com/soywiz/jspspemu/actions/runs/53279783335)

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI Codex
- Model — Unavailable (not exposed by runtime)
