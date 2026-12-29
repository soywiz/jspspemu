# Keep clean physical VRAM halfword stores in Wasm

## Problem

The Spider-Man 3 combat trace recorded about 1.25 million halfword stores through the JavaScript VRAM bus. The existing Wasm word-store guard could not represent a write to only two bytes of a dirty word.

## Change

Track the same 128-byte span with a 64-bit halfword mask. A word store marks two bits and a halfword store marks one. Bind the existing store import to a shared helper that accepts aligned physical halfword writes after checking the live GE page flag. Group changes, byte stores, device writes, mapped mirrors and GE-owned pages use the original bus. Publishing the two halves of the mask records exactly the bytes written by the CPU.

## Verification

- The new regression failed because all halfword stores took the bus. It now checks mixed word and halfword writes across the 64-byte mask split and the 128-byte group boundary, an untouched neighbouring halfword, precise dirty span publication, and a fallback after the GE claims the page.
- Chrome with WebGPU at 4× and xBRZ, explicit Wasm, turbo, and European Spider-Man 3 slot 1. The first comparison measured matching reload medians of 2,382 ms for word stores alone and 2,306 ms with direct halfword stores. Twenty-three of 24 windows matched.
- The production comparison measured first-restore medians of 2,595 and 2,404 ms and reload medians of 2,424 and 2,304 ms. Twenty-one of 24 windows matched 126 presentations, 378 successful enqueues, and the final canvas hash. Three control windows were excluded, two with a different final image and one with fewer presentations. No replays generated JavaScript dynarec regions. The encounter still averages about 55 FPS across this window.
- The build, 1,287 unit cases, and 12 serving checks passed. Eight PSP integration cases passed with both Wasm and the interpreter, including LSU, cache operations, LL/SC, eDRAM swizzling, transfers and render target copies.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
