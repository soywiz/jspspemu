# Reduce CPU worker compilation overhead during the first fight

## Problem

The first run of the Attica encounter spent appreciably more time compiling than subsequent loads. Instrumentation separated JavaScript generation from WebAssembly construction. Over the first 5,084 generated functions, preparing Wasm took 202.8 ms, including 122.3 ms just assembling bytes. Tuning runtime dispatch alone would leave this cost in place.

## Change

Reuse register read encodings and the physical RAM bounds expression for each emitter. Append branch exits to the single-use block bodies. Size the code section once and copy the length prefixes and bodies into one final byte array. Keep asynchronous compilation, invalidation and the JavaScript fallback unchanged.

## Verification and risks

- A new test executes the beginning and end of a 127-function module with multi-byte function lengths and indices. Build, 282 unit tests, server checks, 27 PSP CPU cases in both normal and interpreted modes and nine experimental Wasm cases passed.
- A second cold trace covered 5,415 functions. Preparation dropped from 39.9 to 19.6 ms per thousand functions and the included packing time dropped from 24.1 to 4.2 ms. The batch boundaries varied. JavaScript generation still cost about 75 ms per thousand.
- In the 2× browser player, the first 25 seconds of movement and attacks in Attica averaged 56.06 FPS, with 45.16 FPS over the first 5.3 seconds. Reloading the same fight yielded 1,490 presentations in 25.005 s (59.59 FPS) and 1,078 in the last 18.004 s (59.88 FPS at 100% guest speed). Both stayed on WebGPU. The final scene showed the combatants, background and HUD. Earlier frame-order checks are in [the immediate flip entry](2026-12-19-god-of-war-immediate-flips.md).
- Cold compilation can still cause dips. These measurements cover the opening fight. The linker consumes each body once, so a future implementation that retries a batch must first regenerate the bodies.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
