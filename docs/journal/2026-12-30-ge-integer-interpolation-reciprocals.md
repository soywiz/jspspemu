# Normalize integer GE interpolation divisors with shifts

## Investigation

Replayed 240 guest vblanks from the [first HIN race](2026-12-30-juiced-2-first-hin-race-replay.md) in headless WebKit with 4× rendering, xBRZ and the dedicated Wasm backend. Each variant reused the same GE worker and route. Early runs of the unchanged renderer ranged from 39 to 47 FPS as the process warmed. Reusing the prepared projection when calculating triangle positions had no repeatable throughput gain. Combining it with the integer reciprocal lookup lowered the median to 44.51 FPS against 46.37 FPS in the neighboring controls. The projection trial stayed in the diagnostics.

An isolated browser benchmark checked 20,000 sample divisors and exponent boundaries against the prior formula. A lookup of only the reciprocal segment coefficients retained the original floating-point normalization and took about as long as the original. The integer normalization and full lookup used 21–22 ms per 2.4 million calls in warmed WebKit measurements, against 91–92 ms in the control. Chrome measured 82.8–83.0 ms against 98.7–99.0 ms in the same warmed comparison. A version that normalized with floating-point multiplication and flooring after computing the integer exponent took 107.5–109.9 ms in Chrome.

The race trace counted 223,915 interpolation divisors in one replay, all in the unsigned 32-bit integer range. The kernel comparison repeated with 6,998 evenly sampled real divisors and matched the reference on every value. At about 2.4 million calls, the two latter WebKit measurements took 24 ms with the full table and 121 ms with the original code. Chrome measured 29.8–30.1 ms and 102.3–102.5 ms respectively.

## Change

Use the highest set bit and shifts to normalize positive 32-bit integer areas. Look up the fixed-point reciprocal for the resulting significand and apply the exact power-of-two scale. The table occupies 256 KiB and is created on first use. Divisors outside the integer range continue through the existing calculation.

## Verification

The regression checks every significand, large integer divisors, and the fractional and wide paths. It also checks that the integer path skips logarithms. The original implementation failed that assertion with two integer logarithm calls. The integer lookup replayed at 45.85–47.69 FPS in WebKit. Neighboring controls reached 45.78–47.60 FPS. The game-area captures matched pixel for pixel on warmed replays, with zero JavaScript dynarec compilations and zero Wasm failures. The measured gain is in the isolated kernel, and sustained frame rate still varies below 60 FPS.

On the production bundle, the last warmed WebKit comparison measured 47.08 FPS with the integer path and 45.62 and 47.99 FPS in the surrounding controls. Earlier replays of both paths were slower in that session. Warm Chrome trials reached 52.86–53.38 FPS with the change and 52.86–54.97 FPS in the controls. Warm game-area captures matched within each engine. Installed Safari was outside this test.

The production build, all 1,710 unit tests and 14 server checks passed. Six PSP fixtures passed on both Wasm and the interpreter. They cover triangles, triangle strips, triangle fans, Bézier patches, lines and texture rotation.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
