# Keep the first fetched PRIM when composing a draw batch

## Problem

A 4× Spider-Man 3 combat profile sampled 495 ms waiting for synchronous GE enqueue replies and 65 ms directly in the unindexed primitive loop. The GE worker spent about 1.69 s idle in the same 2.64 s window. The primitive loop fetched its first command again after the list runner had decoded its topology and vertex count. If the CPU replaced that word between reads, the first draw could combine the old topology with the new count.

## Change

Start a batch with the vertex count already decoded by the list runner. Subsequent PRIMs still use fresh command reads and respect the stall address, topology and fan rules. PPSSPP and Jpcsp likewise get the first primitive type and count from the command already passed to the handler. [PPSSPP PRIM handler](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUCommonHW.cpp#L879) · [Jpcsp PRIM handler](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L2474)

## Verification

- The new regression replaces a five-vertex command immediately after it is fetched. The previous renderer drew five vertices across two strips. The current renderer draws all nine, advances the vertex pointer by nine vertices and reads the initial command once.
- The combined web build passed, along with 1,251 unit tests, 12 serving tests and nine PSP cases on both Wasm and the interpreter. These included line strips, triangle strips, fans, invalid primitives and continuation.
- Chromium replayed Spider-Man 3 vblanks 8818–8944 at 4× with xBRZ and turbo. Nineteen of 20 windows matched the 378 enqueues, 126 timed presentations and final canvas fingerprint. The excluded warm window had 357 enqueues and 119 presentations. All eight replays in the second comparison matched. Warm controls took 2.563–2.644 s and matched candidate windows took 2.557–2.636 s. The fix preserves the GE's first decoded command. The measured scene still runs below the original frame rate.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
