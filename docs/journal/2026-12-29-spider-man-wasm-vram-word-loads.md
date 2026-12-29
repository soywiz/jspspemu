# Keep clean physical VRAM word loads in Wasm

## Problem

An earlier trace of the Spider-Man 3 combat checkpoint counted about 3.58 million scalar word loads entering the JavaScript VRAM bus. Many of these loads read physical bytes that the CPU and GE already share. The GE can still claim any page, so the load must check the live ownership flag.

## Change

Bind the shared blocks' existing load import to a Wasm guard. It reads a word directly from the first VRAM bank when the page is free and the current memory instance uses the shared ownership flags. RAM aliases keep their current direct paths. Reads that require address translation, device handling, or GE data use the original bus address and publish outstanding dirty ranges before making the bus call. The guard lives in the dispatcher module, leaving the generated block bytes unchanged.

## Verification

- Chrome with WebGPU at 4× and xBRZ, explicit Wasm, turbo, and European Spider-Man 3 slot 1. In the first comparison, matching reload medians were 2,523 ms for the control and 2,345 ms for the guard. Twenty-one of 24 windows matched.
- In the production repeat, the first-restore median moved from 2,663 to 2,419 ms and the reload median from 2,538 to 2,366 ms. Twenty of 24 windows matched 126 presentations, 378 successful enqueues, and the final canvas hash. Three windows with a different final image and one with fewer presentations were excluded. Both builds had mismatches. Neither series generated JavaScript dynarec regions. The matching production reloads correspond to about 53 FPS across the window, so the game remains in the slow category.
- The new regression failed because all three clean reads used the bus. It now verifies clean reads after a store, an unaligned alias, raw floating-point bits, a device access, publication of the exact dirty range, and a live transition to GE ownership before a branch delay-slot load. The grouped-store regression uses a mirrored read to force the bus handoff.
- The web build, 1,285 unit cases, and 12 serving checks passed. Eight PSP integration cases passed with both Wasm and the interpreter, covering scalar memory access, the data cache, LL/SC, eDRAM swizzling, transfers and render target copies.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
