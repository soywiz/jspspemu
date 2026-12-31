# Submit overdue Wasm batches while interpreting a hot region

## Investigation

The first resumed vblank in the MediEvil Crypt checkpoint still spent most of its CPU time interpreting while Wasm code was pending. A headless WebKit trace followed the busiest dispatch entries. One direct-entry region was first visited at 128.64 ms and stayed in the CPU worker's pending queue until 160.18 ms. The compiler received that request at 160.30 ms and replied at 162.44 ms. The CPU worker installed the code at 166.52 ms. The nominal four-millisecond batch timeout had expired during interpreted execution.

Flushing a whole batch after 8, 32, or 128 visits, regardless of elapsed time, produced overlapping or longer cold peaks. Submitting only the hot region on its 128th visit measured 150–153 ms, against 153–154 ms in those controls. Raising the threshold to 384 measured 154–165 ms. The elapsed-time check retains the existing four-millisecond batching policy.

## Change

When the CPU reserves a partial Wasm batch, track the deadline alongside its timer. Repeated execution at any entry of a queued region periodically checks that deadline. When due, the CPU posts the batch through the existing asynchronous compilation path. Regions in flight stop polling, and they cannot cause unrelated queued work to submit early. Invalidation clears the timer and deadline. Root and interior entries share the same reservation, so neither repeat analyzes or compiles the guest code again.

## Verification

The regression holds the host timer while advancing a fake clock. It verifies that repeated visits preserve a batch before the deadline, submit it once the deadline expires, and leave an unrelated batch alone while the first request is in flight. It then executes the installed entry and checks the guest result and JavaScript compilation count. The old implementation failed the immediate submission assertion. The build, 183 focused Wasm unit tests, 1,782 full unit tests, and 14 local server tests passed. Eight selected PSP tests passed with Wasm and again with the interpreter, covering instruction cache, unaligned jumps, LSU, VFPU prefix hazards, vblank and thread wakeups. The first isolated Deno bundle could not resolve the external `ws` module. Linking the existing project dependencies resolved the error.

## Browser replay

Restored the same local game states and advanced 140 guest vblanks in each run, with 4× WebGPU and the dedicated Wasm compiler. MediEvil used native textures and split CPU and GE workers. The Type-0 combat replay used xBRZ and WebKit's unified CPU and GE worker. All runs recorded zero JavaScript dynarec compilations and zero Wasm failures.

| Replay | Longest cold interval, control / change | Warm FPS, control / change |
| --- | ---: | ---: |
| MediEvil, WebKit, two pairs | 151–156 / 150–153 ms | 58.98–58.99 / 58.97–58.98 |
| MediEvil, Chromium, one pair | 146 / 147 ms | 59.07 / 59.09 |
| Type-0, WebKit, one pair | 245 / 237 ms | 26.95 / 28.23 |

All three MediEvil warm captures matched their game crops pixel for pixel. Differences between cold captures also occurred on earlier control launches. Type-0 initially presented 52 and 55 frames. The earlier smaller Type-0 trial had overlapping cold results and presentation counts, so the final pair cannot establish a throughput gain.

An instrumented production pair replayed MediEvil in WebKit. It requested the same busy region 17.7 ms after its first interpreted visit in the control and 1.2 ms after it with the change. Installation occurred at 149.0 and 132.2 ms from the start of the replay. The interpreter executed 660,994 and 560,909 instructions before the first vblank. The number of compiler requests in that window rose from 77 to 81. Instrumentation raised the first interval to 196 and 181 ms. The uninstrumented WebKit replay still has a visible first-frame hitch. Installed Safari remains unverified.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
