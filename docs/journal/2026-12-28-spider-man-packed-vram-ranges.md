# Transfer large CPU VRAM write batches as address pairs

## Investigation

The [first-bank access trace](2026-12-28-spider-man-first-bank-vram.md) recorded 268,596 exact ranges published to the GE in the Spider-Man 3 combat replay. Posting large arrays of range objects requires the message port to clone each object. Expanding the intervals to page boundaries would also invalidate GPU-resident bytes between CPU writes.

## Change

The CPU worker packs batches of 32 or more ranges into a transferable array of inclusive starts and exclusive ends before sending them on its message port. The GE applies the pairs in order. Small messages and the shared mailbox stall shortcut retain their existing formats. Exact invalidation preserves GPU ownership in the gaps.

## Verification

- The new regression exercised the equivalent of a message-port transfer via structured clone. It originally failed because the port received range objects and no transferable. It now verifies a 40-range transfer, CPU-written bytes, GPU-resident bytes between them, and a separate one-range message.
- In the balanced Chromium prototype comparison at 4× and xBRZ, packing the ranges reduced the second-load combat median from 2,597 to 2,525 ms after the first-bank access change. Time spent waiting for GE enqueue replies fell from 606 to 560 ms. All windows matched 378 enqueues, 156 presentations and identical image captures.
- The final web builds reproduced the gain over six launches of the same replay. The first-load median fell from 2,841 to 2,795 ms, and the second-load median fell from 2,588 to 2,534 ms. The latter spent 574 ms waiting for GE enqueue replies, down from 607 ms. All 12 captured images were byte-identical. The scene still ran slower than its emulated time.
- Tracking exact dirty bytes with a separate bitmap was also tested. Combining it with the packed messages yielded a second-load median of 2,582 ms, so the existing interval tracker was retained.
- The web build passed, along with 1,018 unit checks and 12 serving checks. All 11 selected PSP GE and transfer tests passed with both JavaScript and Wasm.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
