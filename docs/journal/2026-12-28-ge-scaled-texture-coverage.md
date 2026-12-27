# Skip triangle expansion setup when WebGPU supplies coverage

## Problem

Upscaled GE draws use WebGPU sample positions. Texture plane setup still allocated clip-space coordinate arrays, copied the triangle indices and calculated an expansion center. The renderer only reads those values for expanded triangles under native or precise coverage.

## Change

Only prepare an expansion record for native or precise coverage. Scaled draws keep the exact texture coefficients and coverage edges used for mip selection. The per-triangle fallback explicitly writes zero expansion so a scaled draw cannot inherit the preceding draw's expansion.

## Verification

- The unit fixture initially failed because 4× draws still included the expansion record. It now confirms that 1× and precise draws expand and that all three paths produce the same texture coefficients.
- At 4× with xBRZ, matched Type-0 replays set up about 210,000 triangles between guest vblanks 35318 and 35575. Warm preparation time fell from 409–423 ms to 369–372 ms. The full interval ranged from 4.46–4.50 seconds before the change and 4.42–4.50 afterward.
- The web build, 805 unit tests, 12 server tests and five Deno WebGPU fixtures passed.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
