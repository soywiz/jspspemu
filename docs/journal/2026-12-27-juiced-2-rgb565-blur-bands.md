# Bound RGB565 blur samples before scheduling GE barriers

## Problem

Juiced 2 repeatedly applies a separable blur through two adjacent RGB565 surfaces during a race. The GE read-hazard check used the declared 256-row source on every sprite. One scratch surface begins 136 rows after the other, so most sprites appeared to read pixels that earlier sprites were still drawing. This split each blur pass into small WebGPU submissions and assembled a new resident texture at nearly every split.

## Change

For 2× and 4× Fast rendering, use the existing sprite footprint check when sampling an unswizzled narrow RGB565 surface into another RGB565 surface of the same pitch. A through-mode sprite with a one-to-one vertical span and clamp addressing needs only the source rows through the far UV endpoint, including the last bilinear tap. The draw uses the same copied vertices as the bounds check. Queue order stays the same, and a footprint that reaches a pending write still submits the preceding draws before reading the texture.

## Investigation notes

- The race made no mapped framebuffer reads during a 3.5-second trace. Allowing two to eight presented frames between queue fences still yielded about 26–27 FPS.
- Keeping more decoded texture versions or retaining cached textures for five times as many submissions yielded 26–27 FPS as well. The allocations came primarily from resident framebuffer textures assembled by the repeated GE barriers.

## Verification

- A regression test runs two sprites against adjacent targets. The original code split them into two submissions. The new path keeps both in one submission when only rows 0–135 can be sampled. It still splits when the filter can reach row 136, with repeat addressing, or with Fast bounds disabled.
- In four alternating runs from slot 4, presented FPS rose from 27.1 to 39.9 at 1920×1088, and guest speed rose from 45.2% to 66.5%. WebGPU submissions fell from 96 to 19 per presented frame and temporary texture allocations from 86 to 23.
- Game captures at vblanks 53786 and 53850 were byte-identical with and without the change. The race still runs below its original 60 FPS at 4×.
- The production build, 663 unit tests, 12 player checks, 89 WebGPU edge and framebuffer restoration checks, and nine selected PSP rendering integration cases passed.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
