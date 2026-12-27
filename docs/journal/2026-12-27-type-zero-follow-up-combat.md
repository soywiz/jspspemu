# Verify combat past the opening plaza in Type-0

## Verification

On `81303e86`, restored the plaza state, defeated an enemy and advanced through the first gate to a group of soldiers. The first 13-second sequence presented 377 frames and advanced 12.58 seconds of guest time at 4×. The next 10.51 seconds advanced 10.11 seconds of guest time. Saved the second encounter in slot 2 of the isolated Chrome profile and confirmed that it loaded.

The second checkpoint needs a longer controlled replay. One run crossed into the next area and presented 439 frames in 15.11 seconds while the PSP clock advanced only 6.74 seconds. A separate instrumented ten-second run advanced 9.66 seconds of guest time. It recorded roughly 248,000 prepared batches and 4,072 submissions, with no synchronous framebuffer downloads or destination feedback copies. The presentation counter alone was insufficient to establish game speed across the transition.

Disc 1 remains in `5. slow`. The second encounter is reproducible from slot 2. Chapter progression and swapping the UMD were outside this check.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
