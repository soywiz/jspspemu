# Measure callback checks and arithmetic exits in Spider-Man 3

## Investigation

The Chromium profile after [sharing Wasm RAM guards](2026-12-28-spider-man-wasm-word-access-runs.md) matched the combat replay's 378 GE enqueues, 156 presentations, and reference image at 4× with xBRZ. The replay took 2,730 ms under profiling. The CPU worker waited 513 ms for enqueue replies and sampled about 166 ms in the JS-to-Wasm entry trampolines, 31 ms in the Wasm cycle boundary check, and 18 ms checking for pending callbacks during interrupt resume.

A prototype implemented `DIV` and `DIVU` in Wasm with the zero-divisor and signed-overflow results from the PSP [division fixture](../../data/pspautotests-disabled/tests/cpu/cpu_alu/cpu_div.expected). Another routed `VOCP` through the existing prefix-aware VFPU helper without leaving the compiled block. The eight-launch comparison replayed vblanks 8818–8944 twice per launch. The second-load medians were 2,384 ms for the control, 2,389 ms for division, 2,424 ms for `VOCP`, and 2,431 ms for the combined prototype. One combined window presented 155 images instead of 156 and was excluded. The other 15 windows matched the reference. The existing instruction dispatch remains in use.

A separate comparison reused the JavaScript dynarec's guarded cycle check after each Wasm dispatch. That path took 2,379 ms on its one matched second load, close to the 2,387 ms control median. An early return for a thread without registered callbacks reduced the matched second-load median to 2,349 ms. Combining both changes took 2,344 ms. The candidate runs used the same frame and enqueue checks. One control first load and one cycle-check second load were excluded because they drew fewer frames.

## Change

The callback poll returns immediately when the thread has no registered callback set. Threads with a set still scan callbacks in registration order. A regression checks that an empty poll skips array iteration and that notifications remain visible until the registration is removed. Before the change the empty poll entered the array iterator once.

## Verification

- The final Chromium comparison replayed the encounter twice per launch in eight balanced launches. All 16 windows matched the 378 enqueues, 156 presentations, and reference image. The callback change reduced the second-load median from 2,365 to 2,341 ms (1.0%). The corresponding first-load medians were 2,606 and 2,604 ms. The encounter remains below original speed at 4× and xBRZ.
- Adding the [native truncation prototype](2026-12-28-spider-man-wasm-truncation.md) to the callback change produced a second-load median of 2,351 ms. The published change uses the callback optimization on its own.
- The web build passed. All 13 selected callback, FPU, ALU, and GE integration cases passed in JavaScript, interpreted, and experimental Wasm runs. After incorporating the upstream LED change, all 1,046 unit cases and 12 serving cases passed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
