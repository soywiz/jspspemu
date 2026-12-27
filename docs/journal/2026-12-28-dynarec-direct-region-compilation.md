# Compile JavaScript CPU regions in one function

## Problem

Loading the Type-0 disc 1 boss checkpoint on a fresh player compiled about 6,000 JavaScript regions before guest vblank 35575. A warm replay compiled 45. A cold browser profile recorded about 219 ms emitting JavaScript, 247 ms elsewhere in the function factory, and 178 ms preparing linked WebAssembly blocks. The first cold 0.67-second interval spent about 246 ms in the recorded CPU generation path.

## Change

Construct the executable JavaScript region directly with `Function`. Bind its existing argument table and give it the same guest-address name for stack traces. This removes the generated outer factory while keeping the code, clock handling, register access and invalidatable jump targets in the region.

## Verification

- The regression first saw a factory with only an `args` parameter. It now checks the direct function parameters and executes a linked jump and both delay slots, including the return to the expected guest PC.
- The web build, 806 unit tests and 12 server tests passed. Nine PSP CPU fixtures passed under both the JavaScript dynarec and the interpreter. The built Chrome player restored slot 2 without a game error dialog.
- In Chrome at 4× with xBRZ, two fresh-worker slot 2 replays took 5.87–5.89 seconds with the factory and 5.65–5.73 seconds with direct compilation. The first 37 guest vblanks averaged 1.51 and 1.45 seconds respectively. Warm replays overlapped at 4.43–4.53 seconds. Removing instruction comments alone made no meaningful change in elapsed time, so the comments remain available for debugging. Use elapsed guest progress for this comparison because the generation counter no longer covers the same JavaScript compilation phases.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
