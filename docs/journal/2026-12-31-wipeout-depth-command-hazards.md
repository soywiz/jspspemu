# Keep a short depth target out of neighbouring GE commands

## Investigation

The WipEout Pure Vineta K grid replay used 4× WebGPU rendering, xBRZ, and split Wasm and GE workers. In a timestamp trace of 200 guest VBlanks, the render target at `0x04154000` accounted for 10,176 geometry passes and 785 ms of GPU time. Most of those passes contained a single draw. The rest of the geometry time was dominated by the two display buffers.

Tracing the GE's dependency checks showed that the scratch depth target at `0x0415C000` uses 128 rows. The tracker assumed 272 rows, so the mapped interval ended at `0x04170000` and overlapped live list instructions near `0x04168840`. This caused a render submission before decoding the next command even though WebGPU would only stage depth through `0x04164000`. In the warm 300-VBlank diagnostic replay, there were 14,265 command-fetch submissions that started on the scratch color target. Applying the depth bound eliminated those submissions. The actual texture barriers and the list's completion work were still exercised. PPSSPP also checks for overlapping queued writes before consuming graphics memory. [PPSSPP software transform unit](https://github.com/hrydgard/ppsspp/blob/master/GPU/Software/TransformUnit.cpp)

## Change

The GE tracks pending depth writes through the inclusive draw bottom computed from the region and scissor registers. It keeps whole depth rows, applies the existing eDRAM address translation, and allows for render targets taller than the LCD. The underlying renderer, depth sampling, and CPU and texture visibility barriers keep using their existing paths.

## Verification

- One new regression puts the GE command list in VRAM next to a 128-row depth target accessed through the translated mirror. It submitted the two draws separately before the fix and grouped them afterward. A second regression verifies that a read of the bottom depth row still overlaps, checks a disjoint command address, and repeats the checks with a 384-row region and a taller scissor.
- In the 300-VBlank production comparison, warm WebKit runs ranged from 40.20–40.56 FPS before the fix to 41.56–48.23 FPS afterward. The cold ranges overlapped. A paired headless Chrome run improved from 49.42 to 55.45 FPS warm. The measured windows presented 295–296 game images.
- In a separate 600-VBlank turbo pair headless WebKit improved from 40.05 to 47.72 FPS cold and from 42.06 to 52.56 FPS warm. Warm p95 fell from 27.40 to 24.18 ms. The longest cold interval was around 131 ms after the change. The warm headless Chrome candidate reached 57.49 FPS in the same turbo run. All turbo replays presented 598 frames.
- The production build, 1,785 unit tests, 14 server tests and all 149 tests in the focused Deno graphics run passed. Eight PSP graphics fixtures covering call stack depth, block transfer, eDRAM swizzling, queues, primitives, and render target copies passed on Wasm and the interpreter.
- These replays used Wasm and recorded zero JavaScript dynarec compilations and zero Wasm failures. WipEout Pure remains in `5. slow`. Native Safari remains unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
