# Reuse safe VRAM intervals for GE command fetches

## Problem and investigation

The GE read 2.33 of 2.82 million commands per second from VRAM in Attica. Batching dummy commands and bone matrices in main RAM barely changed the result. Deferred framebuffer writes covered those addresses on paper, even though row padding or replacement uploads had left the actual list bytes readable. Checking 4 KiB against just the outer write bounds missed this opportunity.

## Change

FastMemory checks 512-byte physical VRAM pages with the existing precise pending-byte predicate. Remember the most recent hazard-free page. Read actual command words from the shared buffer and retain normal checks for mixed pages, mirrored addresses, access handlers and cached main RAM. Adding a deferred write invalidates the proof. Only the absence of a conflict is cached, never guest bytes. A temporary prototype that stored an extra memory view in instance state broke slot restoration and was discarded.

## Verification and risks

A padding test initially failed due to repeated checks. It exercises invalidation inside the same page, access handlers and the lack of speculative downloads. Build, 279 unit tests and six PSP cases covering render target copies, three transfer variants, lines and dcache passed. Slot 2 restored correctly. With the same experimental local Wasm linking, the GE dropped from about 19 to 13 ms per swap in separate combat samples. In the first 15 seconds of steady play, the game requested approximately 59 swaps per second and fewer were presented. Results depend on the fight and warmup. Any future source of deferred VRAM writes must invalidate the same proof.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
