# Keep clean physical VRAM byte stores in Wasm

## Problem

After direct word and halfword writes, the Spider-Man 3 combat trace still recorded about 638,000 byte writes through the JavaScript bus. The halfword mask could not represent a write to only one byte.

## Change

Use two 64-bit masks for the existing 128-byte span. Byte, halfword and word writes each mark their exact byte lanes. The existing narrower-store import routes byte writes through the same shared-memory and live GE ownership guards. The bus still handles group changes, translated banks, device addresses and GE-owned pages.

## Investigation notes

The initial comparison tested 64- and 128-byte groups. Matching reload medians were 2,321 ms for the control, 2,296 ms for the 64-byte group, and 2,273 ms for the 128-byte group. In the repeat, reusing the group address as an empty-mask sentinel measured 2,388 ms without byte writes and 2,295 ms with them. The 128-byte masks without the sentinel measured 2,287 ms against a 2,362 ms control. The simpler guard from the first trial was retained.

## Verification

- The new regression failed because every byte store used the bus. It now checks mixed-width writes at the 32-, 64-, and 128-byte boundaries, untouched neighbouring bytes, exact dirty ranges, and a delay-slot write after the GE takes ownership.
- In the production Chrome comparison at 4× and xBRZ with explicit Wasm and turbo, the first-restore median moved from 2,526 to 2,420 ms. The reload median moved from 2,384 to 2,295 ms. Twenty-three of 24 combat windows matched 126 presentations, 378 successful enqueues, and the final canvas hash. One candidate window with a different final image was excluded. All runs generated zero JavaScript dynarec regions. This window still runs below the original frame rate.
- The production build, 1,288 unit cases, and 12 serving checks passed. Eight PSP integration cases passed with both Wasm and the interpreter, including LSU, cache operations, LL/SC, eDRAM swizzling, transfers and render target copies.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
