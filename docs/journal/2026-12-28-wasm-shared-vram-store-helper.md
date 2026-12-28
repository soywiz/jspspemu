# Share the compiled VRAM store guard across Wasm blocks

## Problem

After batching [sparse VRAM writes](2026-12-28-medievil-sparse-vram-writes.md), the compiler still emitted the same address bounds, dirty-mask and GE ownership checks for every word store in each shared-memory module. Cold replays generated more than 8 MB of Wasm for the first 180 vblanks in Dan's Crypt.

## Change

Compile the VRAM store helper once in the dispatcher module. Shared-memory blocks import its Wasm function for stores outside their direct RAM path. The helper uses the same live GE ownership flags and dirty-word mask. It still uses the JavaScript bus for accesses outside its fast path. Standalone blocks continue to use their existing bus imports. The module builder adjusts function table entries and local tail calls for the additional import.

## Verification

- Alternated the inline and shared variants twice in Chrome on a MacBook M1 Max. Each launch restored the same Dan's Crypt save, replayed 180 guest vblanks at 4× with turbo, restored again and replayed the same input.
- In the two cold runs per variant, Wasm submitted for compilation fell from 8.55–8.77 MB to 6.27–6.53 MB. Byte emission time fell from 175–182 ms to 134–136 ms. The longest cold frame dropped from 231–242 ms to 207–208 ms. Warm route timings overlapped.
- At normal speed, the two cold passes took 3.543–3.548 s inline and 3.491–3.538 s with the shared helper. Warm passes took 3.009–3.029 s inline and 3.025–3.116 s with the helper. The camera segment still sometimes falls below 60 FPS once warm.
- The build passed 1,133 unit tests, 12 web server checks and 11 selected PSP cases in Wasm mode. These cover sparse stores, GE ownership, direct link invalidation, delay slots, mirrored eDRAM transfers and depth precision.
- The interpreter run passed the same unit suite and four selected PSP cases. Its first unit-suite attempt stopped on a timing-sensitive MPEG callback under the JavaScript backend. It passed unchanged in the repeat.

The shared helper reduces cold compiler work. The initial pause after restoring a game is still visible.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
