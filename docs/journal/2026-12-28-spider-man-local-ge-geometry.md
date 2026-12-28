# Reuse geometry storage inside the WebGPU worker

## Investigation

In the Spider-Man 3 combat checkpoint at 4×, the GE worker prepared about 463 MB of packed transfers across 628 submissions including the restore and lead-in. About 390 MB were vertex and index bytes already present in the draw buffer. The worker copied those bytes into a serialized transfer on the same thread, then the renderer staged each used range for WebGPU.

The [direct GPU upload comparison](2026-12-28-spider-man-direct-geometry-upload.md) changed the second copy and increased WebGPU writes in the warm comparison. This change targets the transfer preparation before the renderer stages its uploads.

## Change

When decoding and rendering run in the same GE worker, the transfer lends its vertex and index views to the renderer. The draw buffer switches storage when it resets. After the renderer releases the previous transfer, its arrays are available for the next draw. The clipping cache keeps its own input bytes when the source storage can be reused. Saving a frame packs the live views into the usual independent snapshot buffer alongside texture and context bytes.

## Verification

- Both new regressions failed against the earlier code. The geometry test verifies the storage stays live until release and that an exported transfer survives later writes to the recycled arrays. The clipping test edits the source of a cached mesh in place and verifies the new result. All 242 focused GPU tests passed.
- The first Chromium comparison replayed vblanks 8818–8944 at 4× with xBRZ. The warm median fell from 2,881 to 2,790 ms, a 3.3% throughput gain. All eight replays recorded 378 enqueues, 156 presentations including lead-in, and matching captures. In the equal 628-submission cold samples, transfer bytes fell from 462,546,272 to 72,450,496. The clipping cache copied about 7.3 MB of geometry to keep those entries independent.
- The final build repeated the comparison in reverse order. Of 20 total replays, 19 produced byte-identical captures. One warm baseline replay showed a different image despite matching the enqueue and presentation counts. Across the image-matched replays, the warm median fell from 2,836 to 2,787 ms, a 1.8% throughput gain. The cold median fell from 3,098 to 3,002 ms. Cold packing time fell from 82 to 43 ms. The encounter still runs below the original rate.
- The web build, 970 unit tests, 12 serving tests, 121 standalone WebGPU tests, and nine selected PSP graphics fixtures passed. The WebGPU texture-plane test rendered the borrowed geometry after resetting the draw buffer and overwriting the next draw's storage, then compared every sampled pixel against packed draws.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
