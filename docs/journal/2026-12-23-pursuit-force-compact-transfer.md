# Read small color transfers through a WebGPU staging buffer

## Problem

After [culling offscreen patches](2026-12-23-pursuit-force-patch-clipping.md), Chrome presented 17.4–18.0 FPS at 4×. In the first chase a 4-byte CPU read at 0x041ff000 triggered a canvas download of 512 × 544 pixels. The destination was a 16 × 16 RGBA block transfer starting at source column 464. Compare PPSSPP ee224a78 FramebufferManagerCommon.cpp FindTransferFramebuffer and Jpcsp 00ac4d6d VideoEngine.java executeCommandTRXKICK for rectangle and pitch handling.

## Investigation and change

A speculative read without waiting completed early enough only once in 112 submissions. Starting the map when the CPU asked for it reached 18.5 FPS. Waiting only with an idle GE also missed reads that arrived during the next draw.

Remember the dimensions of a compact transfer requested by the CPU for four presentations. On recurrence, copy current RGBA rows including stencil into one reusable 4 KiB staging buffer and start mapping at TRXKICK. Limit this to tightly packed, aligned transfers of at most 32 rows. Keep the synchronous fallback for ordinary readers, cancellation, busy staging buffers, pitched targets and 16-bit surfaces.

The GE worker waits at the matching CPU read before acknowledging the request and resuming a suspended list. The normal VRAM resolver still owns the copy, so newer CPU writes survive and an already consumed or discarded transfer cannot write again. No game or VRAM address is special.

## Verification and limits

- Before implementation the CPU read completed prematurely and the WebGPU regression lacked a read preparation path. The build, 649 unit tests, 12 player/server tests, 26 WebGPU restore tests and 21 PSP transfer, primitive, depth and render target cases passed. Tests include pending draws, original stencil bytes, changed data, overwritten words, a synchronous read winning the race and a cancelled map.
- The slot 4 replay reached 26.4 and 28.9 FPS. Holding Cross through the first bend measured 26.2 FPS over 6.5 seconds. A diagnostic run counted 248 compact copies and five full downloads including startup. Camera motion still incurs significant clipping work.
- Another title repeating the same transfer dimensions for GPU use alone can do unnecessary copies until the prediction expires. The optimization does not apply to a synchronous emulation loop without the worker barrier.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
