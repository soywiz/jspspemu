# Share branch and delay slot accounting

## Problem

Each translated branch inlined a second clock update after checking timers, accessing private clock fields from generated JavaScript. The update must never run when the timer check yields at the branch.

## Change

Pass the post-check charge to the compiled clock helper. A branch and its delay slot cost two cycles together. ERET costs one. The interpreter still handles nested branch pairs. Label entries continue polling timers even when the branch is the first instruction.

## Verification

- The clock observer originally saw only the entry and straight-line charges. It now also sees the pair charged once, including when execution resumes at the branch. Used a tolerance for the sum of fractional guest cycles at 333 MHz.
- Build, 263 unit tests, server isolation, 17 PSP cases on JavaScript and interpreter, and nine on Wasm passed.
- In the 2× Attica benchmark, the first five guest seconds improved from 77.5% to 83% of real time. Subsequent windows reached 99.1% and 95.7%. The warm results fluctuate with host load.
- An independent experiment inlined byte and halfword memory operations. During repeated attacks it yielded 94.8–95.6% versus 94.3–94.6% with otherwise identical changes. Left it out given the small difference and extra code per access.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
