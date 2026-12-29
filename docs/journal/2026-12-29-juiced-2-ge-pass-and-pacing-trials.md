# Trace GE pass costs and first-use stalls in Juiced 2

## Measurement

The first HIN race was restored from slot 4 in Chromium with Wasm and xBRZ textures. A dedicated timing build grouped WebGPU timestamp queries by render target and the code that opened the pass. The two main color targets at `0x04088000` and `0x04000000` accounted for about 84% of summed pass time in the first 25 steady vblank intervals at 4×. The same targets accounted for about 70% at native resolution. Pass durations can overlap and are not an estimate of the CPU frame interval.

A separate warm trace over 160 guest vblanks counted about 221,000 textured mesh draws across those two targets. Depth comparisons with depth writes enabled covered about 17.1 million submitted indices. Draws with an always-pass comparison and depth writes disabled accounted for about 325,000 indices. The most common textured paths used clamped depth, with and without shader strip culling. Lighting and environment mapping formed two other recurring paths.

## Trials

All matched 4× runs presented 159 frames. Normal-speed final canvas fingerprints matched across the tested renderers. The replays generated zero JavaScript regions and reported zero Wasm failures or page errors.

| Trial | Warm control FPS | Warm trial FPS | First cold interval in the trial |
| --- | ---: | ---: | ---: |
| Reuse packed texture transfer buffers | 56.88–59.03 | 58.63–58.86 | 222 ms |
| Skip fragment depth output when the pipeline does not use it | 58.40–58.72 | 56.27–58.69 | 1,810 ms |
| Specialize the two clamped textured mesh flags | 58.33–58.84 | 56.07–58.57 | 1,469 ms |
| Also specialize lit and environment-mapped textures | 58.33–58.84 | 58.02–58.84 | 559 ms |
| Bound strip clipping with an approximate transform | 58.58–58.91 | 56.76–59.16 | 1,118 ms |
| Construct float24 scale powers directly or multiply by their inverses | 58.30–58.82 | 56.41–58.83 | 828–1,003 ms |

The shader trials reproduced the earlier long first-use intervals after changing a shader. Later fresh workers in the same Chrome session usually returned to 107–118 ms for the longest cold interval. The tests did not isolate shader processing from other first-use work in those long intervals.

A separate trial collected 53 render pipeline descriptors and created them asynchronously before restoring the race in a fresh worker. The request completed in about 12 ms in each trial. The first long interval was 110.9–114.8 ms, compared with 110.4–111.5 ms in two controls with a populated Wasm artifact cache. The diagnostic performed a descriptor lookup for each draw and therefore cannot establish a difference in sustained throughput. All prototypes stayed outside production.

## Host waits

In the matched 160-vblank replay, the normal-speed repeat load presented 159 frames in 2.706 s without arming a host idle or playback timer. The cold load armed one idle timer and no playback timer, and the idle timer was cancelled before it fired. Changing the timer lead from 0.75 ms to 1 or 1.5 ms produced warm medians of 57.72 and 57.24 FPS against 57.62 FPS in the controls. Timer changes stayed outside production.

A separate warm CPU profile counted about 1,755 ms of idle samples in the emulator worker. The GE worker spent 1,874 ms inside batch rendering with only 65 ms waiting for predecessor queue fences and no mapped framebuffer readbacks. Its largest execution samples were in draw preparation, display list dispatch and clipping. GPU timestamps identify expensive targets, while the actual awaits show that time spent blocked on queue fences is a much smaller part of this replay.

## Framebuffer range lookup

The CPU profile attributed about 69 ms of GE self time to checking for CPU writes to framebuffers. A trial reused the last binary-search position and checked it against live dirty ranges before use. In a fragmented synthetic layout, 80 repeated checks inspected 1,200 ranges with the baseline and fewer than 400 with the hint. An independent byte-coverage model matched the trial across 112,128 queries and interleaved writes, consumes and clears.

Counters placed after the cheap range bounds check recorded zero binary-search attempts across the measured Juiced 2 replays, in both builds. A second check in Spider-Man 3 combat at 4× with Wasm turbo also recorded zero attempts in both builds. Their warm timings overlapped. The sample cost therefore came from the path before the binary search, and the hint stayed outside production.

The full PSP integration suite for the persistent Wasm artifact revision `1c4358a9` completed with 818 cases passing. Juiced 2 remains in the slow category.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
