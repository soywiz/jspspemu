# Profile the snowy street after the VFPU changes

## Finding

On `a377d673`, the first snowy street in Silent Hill Shattered Memories ran at 49.7 FPS and 82.9% guest speed at 4× with xBRZ. Chrome recorded 219 presented frames and 219 synchronous color downloads in 4.40 seconds. Canvas readback occupied 1.86 seconds on the GE worker. Stack samples show the RGB565 snapshot at `0x04170000` being resolved into VRAM for the game's transfer to RAM. Staged snapshots for the other color and depth surfaces did not download in this capture.

A separate CPU-worker profile found matrix products and reductions still present, but none individually accounted for enough time to explain the remaining deficit. The clock getter in `Thread.runStep` received more than half of the profile samples in one recording. The instrumentation could not establish how much of that attribution was active computation versus the profiler assigning elapsed wait time to the resumed stack, so it was not treated as a scheduler bottleneck.

## Result

The earlier asynchronous map and partial-read trials did not establish a sustained speed gain on this same transfer. Shattered Memories stays in the slow group. The next comparison moves to Power Stone Collection to look for an independently actionable performance issue.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
