# Exact nearest copies of RGB565 framebuffers

## Problem and change

A read trace of the song renderer showed a 2 KiB download at `0x04198000` each time the game copied the preceding RGB565 framebuffer. The source copy was eight aligned nearest-filtered sprites sampling rows 0 through 271 at 1:1. The filter margin requested rows 272 and 273, which belonged to an RGBA8888 scratch surface. Extend the existing exact nearest color copy to the clamped RGB565 case. A linear or displaced copy still takes the established path.

## Verification

The unit test failed with 274 rows and passes with 272 after the fix. Linear sampling retains both margin rows, and out-of-range coordinates keep the regular fallback. Build, 655 unit tests, 12 player/server tests and 22 PSP graphics and filtering checks passed.

Chrome at 4× loaded the same state during I Was Wrong. The note lane displayed 36.2 FPS over nine seconds at 97.8% emulated speed. The capture trace observed 51 resident 272-row copies with no RAM fallback. The prior 2 KiB read disappeared. CPU byte reads from a separate 64-wide target still use synchronous downloads. Rock Band stays in `5. slow`.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
