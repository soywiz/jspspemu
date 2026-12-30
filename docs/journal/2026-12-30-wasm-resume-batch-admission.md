# Limit in-flight Wasm resume batches

## Investigation

Replayed 140 guest vblanks from the [first HIN race](2026-12-30-juiced-2-first-hin-race-replay.md) in headless WebKit with dedicated emulation, GE and Wasm compiler workers, WebGPU at 4× and xBRZ. A fresh browser with an imported state interpreted 753,000–802,000 instructions by the second vblank in two traced passes. The first 24-region compilation request returned to the CPU 11–13 ms after playback started. Early replies typically spent about 2–3 ms between the compiler response and CPU receipt. By the end of the second vblank in one replay, 119 batches had finished installation and the first large GE submission had begun. Compiler, emulator and GE intervals can overlap.

Six- and twelve-region demand batches reduced some interpreted work, with no repeatable reduction of the longest frame interval. Six-region batches increased observed CPU installation time in the first 250 ms from about 16 to 38 ms. A 48-region batch gave a larger cold interval in its trial. Shortening a thread's host deadline to 1 or 2 ms while the compiler was busy did not improve the repeated comparison. Two parallel compiler workers brought the interpreted count by the second vblank to 628,000–680,000, from 776,000 in the nearby control, while the longest intervals were 246–261 ms against the control's 244 ms. These variants stayed in the diagnostics.

In one persistent-profile comparison, reopening WebKit without the profile interpreted 834,000–850,000 instructions by the second vblank. Reopening its exact profile clone used 21,000–23,000 instructions and lowered the longest interval from 238–255 to about 146 ms. That improvement comes from the existing saved profile. The trace also showed that the profile submits all its speculative work at once, ahead of any demand requests that arrive while it is being processed.

## Change

Keep at most 24 resume batches in flight per precache operation. Each completed request can admit the next batch while its restore still owns the cache. Demand compilation keeps its own path through the worker. Cancellation stops queued batches and publication still checks the restored instruction words. A new regression holds 27 speculative batches, verifies only 24 begin, installs an independent demand block, releases one batch and confirms that cancellation prevents the remaining batches from starting. The previous code failed with 27 initial requests.

## Verification

Rebuilt the player and compared the production limit with the previous admission behavior. Each engine started from copies of its same closed, seeded browser profile. WebKit's measured peak fell from 137 to 24 in-flight optional batches. Chrome's measured peak fell from 151 to 24 in the first comparison. These counts measure queued work, independent of how many requests eventually complete.

In two paired WebKit reopenings, the previous peak frame intervals were 239 and 263 ms. The limit measured 249 and 252 ms. Presentation throughput overlapped and time before the resumed guest clock fell from 179–182 to 162–166 ms. The first Chrome pair had peak frame intervals of 124 and 140 ms, respectively. A second alternating Chrome comparison measured 117.7–118.2 ms and 45.4–45.6 FPS with the previous behavior, and 115.1–116.5 ms and 45.2–45.6 FPS with the limit. A 48-batch trial reached 118.1 ms in that comparison. These results establish a smaller speculative queue. Frame throughput and peak intervals still vary between launches. Each engine's matched game captures agreed bit for bit and all Wasm replays recorded zero JS dynarec entries and zero Wasm failures.

The production build passed. Both unit runs passed 1,702 tests and 14 server checks. The first PSP selection contained an invalid vblank fixture name. The corrected selection passed instruction cache, VFPU prefixes and `vblankwake` with both Wasm and the interpreter. Standalone Safari and sustained full-speed racing remain open.

After fast-forwarding to include the Utility screenshot picker, the production build and all 1,705 unit tests passed. The same three PSP cases passed again with Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
