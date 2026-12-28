# Profile the remaining cost of movement in Dan’s Crypt

## Problem

After [moving small depth passes to the CPU](2026-12-28-medievil-native-depth-pass.md), the stationary view reached the PSP’s refresh rate at 4×. The first seconds of the moving replay still missed that rate.

## Investigation

- Replayed the same analog inputs at 4× from the isolated Chrome save with both workers and the JavaScript dynarec. In normal playback, all 461 guest vblanks were presented in 7.866 s. Two consecutive 60-vblank windows took 1.084 and 1.101 s. Later 60-vblank windows took about a second each. Fast-forward at 4× presented 491 frames in 7.390 s, with its slowest 60-vblank window taking 1.064 s. The pace varies with the viewpoint, even with frame pacing disabled.
- A separate per-method probe counted 15 generated functions in 3.62 ms. During the most expensive 60-vblank window, guest thread steps took 1.109 s, including 179 ms inside synchronous GE commands. Thread-step time includes host waits. The GE command timings do not represent GPU execution alone.
- A Chrome CPU profile spanning 9.15 s sampled about 1.40 s in the GE mailbox wait, 1.19 s in `FastMemory.sw` and 0.55 s in the WebAssembly store import. This import belongs to the JavaScript dynarec’s WebAssembly block path. The earlier fence-grouping experiment did not materially improve performance, which narrows the next investigation to GE command synchronization and guest memory stores.
- Sampling every 257th `sw` recorded approximately 22.9 million calls during another replay. Of 89,223 sampled addresses, 88,935 were in VRAM. Of those VRAM writes, 74,526 extended the previous dirty byte range. The instrumentation adds work to every `sw`, so its frame rate does not represent the released build. The address and dirty-range counts identify a mostly sequential workload for testing more efficient store handling with the same GE ordering.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
