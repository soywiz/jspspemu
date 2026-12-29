# Measure GE list polling while driving at 4×

## Investigation

Driver 76 slot 4 replayed vblanks 13293–13593 at 4× with xBRZ textures. The Wasm dispatch change did not move the warm replay outside the previous timing range. The published build presented 297 frames in 5.37–5.46 s. The earlier cap took 5.35–5.42 s. The game used no JavaScript CPU regions. The final canvas fingerprints differed across unchanged launches, so the comparisons use matching input, guest vblanks and presentation counts.

The warm published build sent 25,793 `sceGeListSync(Peek)` queries which returned drawing, and 298 which returned completed. The two sets spent 656 ms and 1,724 ms in the synchronous client, respectively. All 298 completed replies took over 1 ms. The elapsed time includes waiting for the worker and overlapping rendering.

## Verification

- One prototype let the CPU return the drawing status from shared memory during an active render, after an ordered peek confirmed the list. A second armed the same shortcut at enqueue. Both fell back to the ordered port when the list changed, the worker was outside rendering, or the CPU had pending VRAM writes.
- The first launch paired the existing launcher with workers expecting a larger mailbox, which prevented the game from loading. The repeat kept the existing buffer shape in both workers. The launch failure was outside the measured comparisons.
- In the repeat that kept the mailbox layout compatible with the launcher, all 12 windows presented 297 frames. Warm control windows took 5.34–5.40 s. Shared peek windows took 5.35–5.38 s. The drawing query count rose from roughly 25,000 to 313,000–499,000 in the same window. Time waiting for completed replies declined, but the increase in polling absorbed it. Both variants were discarded.
- A separate trial reused a word view when comparing a fresh palette load against an immutable snapshot. The first eight windows suggested a 57 ms reduction in the warm median. In the 18-window repeat, the published warm median was 5.387 s and the trial took 5.377 s. The trial's cold median increased from 5.932 s to 5.940 s. The 297-presentation windows had matching guest vblanks and end times within 0.006 guest microseconds. The timings overlapped and the trial was discarded.
- The warm renderer probe recorded 304 transfers and 608 WebGPU submissions. The transfers took 1,764 ms in aggregate, including CPU work and asynchronous waits. The promises returned by submission finalization accounted for 75 ms of waiting. The next comparison can focus on draw preparation and command encoding.
- The game remains in `5. slow`.

## Draw preparation follow-up

Chrome alternated the published build with three renderer trials at 4×. The trials reused the calculated color target within a draw, reused the WebGPU uniform offset array, or skipped model and camera matrix preparation for through vertices outside immediate draws. All 24 windows advanced the same 300 guest vblanks and presented 297 frames. There were no browser faults, runtime dialogs, Wasm failures or generated JavaScript CPU regions.

| Variant | Median first restore | Median subsequent restore |
|---|---:|---:|
| Published | 5.842 s | 5.334 s |
| Shared color target calculation | 5.868 s | 5.334 s |
| Reused uniform offset array | 5.843 s | 5.358 s |
| Deferred matrices for through vertices | 5.855 s | 5.376 s |

None improved the replay, so the rendering code stayed on the published path.

An alternating scale check on the published build also presented 297 frames in each of 12 windows. At normal speed the warmed route averaged about 56.7 FPS at 1× and 55.5 FPS at 4×. The warmed turbo windows averaged 57.6 and 55.5 FPS respectively. Reducing the number of rendered pixels helped modestly and the route still fell below 60 FPS at native resolution. The browser reported the requested render scale in every run.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
