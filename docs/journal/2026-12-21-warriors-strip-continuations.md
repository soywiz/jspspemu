# Copy the tail of a non-indexed strip once

## Problem

The first tutorial fight in The Warriors issued about 5,810 non-indexed primitive runs per frame. Preserving the last vertices for KEEP_PREVIOUS created a view of the last PRIM and two more for the carried vertices. It cleared each destination before overwriting it. Uploading the whole input to the draw buffer also took slices at both ends.

## Change

Pass the byte offset of the last PRIM to PrimitiveContinuation in src/core/gpu/gpu_core.ts. Copy the contiguous suffix once, zeroing missing bytes only for a truncated input. Keep separate vertex lookups for indexed draws and triangle fans because their anchor can be elsewhere. In src/core/gpu/gpu_vertex.ts write directly into the reserved draw buffer and only take a prefix when the source exceeds the requested length.

## Checks and limits

- The new two-strip test in test/gpuTest.ts originally saw 48- and 108-byte source views. It now sees one 24-byte view and verifies the resumed strip contains positions 7, 8 and 9. Build, 478 unit tests, both player checks, 55 standalone WebGPU tests and 26 PSP graphics cases including continuation, culling, fans and strips passed.
- Loaded slot 3 against Rudy in Chrome at 4×. Alternating the two compiled paths during the same grapple gave 4.55, 3.69, 3.68 and 4.47 ms per frame inside the non-indexed handler, in old, new, new, old order. The windows presented 106, 110, 110 and 108 frames in about 3.7 s each.
- The first cold replay while testing both paths presented 138 frames in 5.11 s. Repeating the attack and grab sequence on the final build produced 146 in 5.10 s, almost identical to 146 in 5.11 s before this change. Measured improvement in the handler does not guarantee a faster fight. Released the opponent and reached the heavy attack prompt. Restored slot 2 and measured 171 presentations in 6.10 s at the fence. Reclassified the game as ingame. It can still drop below 30 FPS and later missions are untested.

## Screenshots

Bumper Bash, basic attacks against Rudy at 4×. Both runs reach the same grab and release prompt. The opponent and the automatic camera move between shots.

![Before, The Warriors first grab against Rudy](./images/2026-12-21-warriors-strip-continuations/before.png)

![After, The Warriors first grab against Rudy](./images/2026-12-21-warriors-strip-continuations/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
