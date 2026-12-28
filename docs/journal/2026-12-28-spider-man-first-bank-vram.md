# Reuse the aligned address for scalar VRAM access

## Investigation

The [combat trace](2026-12-28-spider-man-wasm-reciprocal-square-root.md) identified nine instructions that accounted for about 1.88 million VRAM stores. A follow-up recorded 2,117,366 scalar stores, including 622,089 interval insertions or merges. The worker published 268,596 dirty ranges. The measured scalar accesses used the first physical bank and found no pending GPU writes on their pages.

## Change

Fast memory passes its already masked and aligned address to the common access path. Addresses in the first VRAM bank can enter the ownership check directly. The mirrors still translate to their physical bank before the worker checks the page flag or records a write.

## Verification

- The extended regression fails with the original code because byte, halfword and floating-point accesses remap first-bank addresses. It verifies those values through an uncached alias, the translated mirror path and the existing per-store ownership checks.
- In the first six-launch Chromium comparison at 4× and xBRZ, the direct access path reduced the first-load median from 2,896 to 2,846 ms and the second-load median from 2,642 to 2,581 ms. A separate exact byte-mask write tracker gave medians of 2,896 and 2,611 ms in that comparison. All windows matched 378 enqueues, 156 presentations and identical image captures.
- In a second balanced comparison, the first-load medians were 2,905 and 2,897 ms. The second-load median fell from 2,662 to 2,597 ms, with identical captures.
- The web build passed. Both dynarec and interpreter runs passed 1,015 unit checks, 12 serving checks and eight PSP data-cache, GE context and block-transfer cases.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
