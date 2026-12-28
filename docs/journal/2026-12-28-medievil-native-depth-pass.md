# Publish small GE depth targets without waiting for WebGPU

## Problem

In Dan’s Crypt, MediEvil Resurrection reads a 16×16 depth rectangle through a translated eDRAM alias while the GE draws the scene. The download payload was already small. Waiting for the WebGPU queue before each read limited the game to roughly 46 FPS at 4×. The [PPSSPP comparison](2026-12-28-medievil-depth-read-values.md) found that default Metal returned zeros for those loads. PPSSPP’s software depth raster returned real values that survive the game’s mask, so omitting the result would change guest inputs.

## Change

- Rasterize guest depth at native pixel centers when a small, independent depth target begins with a validated through-sprite clear and subsequent depth writes use the supported projected, flat-shaded triangle state. Apply the scissor, provoking alpha discard and greater-or-equal depth test. An unsupported depth draw sends the entire pass through the existing WebGPU readback path.
- Keep rendering the WebGPU attachments at the requested scale. Publish the native 16-bit depth rectangle through the GE worker’s existing visibility barrier after applying queued CPU stores. The eDRAM copy preserves translated holes, pending writes outside the rectangle and newer guest stores. Cache the translated layout for repeated passes.
- The first implementation deferred publication to the guest load. It removed nearly all small GPU downloads, but a trace still spent 1.249 s across 283 synchronous GE read requests during the route. Publishing at the worker barrier eliminated those requests on the instrumented replay while preserving the original ordering.

## Verification

- Replayed the same analog movement around the crypt doorway in Chrome with the JavaScript dynarec, separate CPU and GE workers and 4× rendering. Toggling only the native depth path gave 459 presentations in 7.827 s (58.65 FPS), versus 479 in 10.363 s (46.22 FPS) with legacy depth downloads. The run counted 493 native depth publications and one small GPU download, versus 133 small downloads with the legacy path. The endpoint varies with the polling interval. The stationary scene averaged 59.95 FPS in a separate replay.
- A separate instrumented replay logged 24 nonzero depth halfwords supplied to the game. Three survived its mask. The raster uses native pixel centers, which can differ at edges from the previous 4× WebGPU sample position. Matching real PSP values across all scenes remains unverified.
- A worker-only experiment let the WebGPU submission fence group span multiple presentations. It reduced the time awaiting submissions from 75–91 ms to 15–16 ms over the same moving route. The FPS ranges overlapped across two runs of each variant (58.30–58.59 and 58.44–58.52). The gain did not justify queueing more work across frames, so the existing fence policy is still used.
- `npm run build` succeeded. The unit suite passed 1,083 cases and the web-server suite passed 12. The two depth precision and three eDRAM transfer PSP autotests passed. Added unit coverage for alpha discard, depth ordering, scissoring and preservation of neighboring and newer writes.

MediEvil remains in the slow tier. This route improved by about 27%, with sustained 60 FPS across rooms still to verify.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
