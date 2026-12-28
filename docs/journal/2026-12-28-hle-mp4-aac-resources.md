# Manage the AAC decoder lifetime in sceMp4

## Problem

The MP4 demultiplexer decoded AAC, but guests could not reserve an explicit decoder pool, release an individual context or terminate the pool. The pinned references leave these exports unimplemented. The PSP timing program calls `InitResource(1)`, `Init`, `Decode`, `Exit` and `TermResource` in that order. Its timing macro discards the lifecycle return codes, so the baseline could finish playing the clip with missing imports. [PSP timing source](../../data/pspautotests-disabled/tests/video/mp4/mp4timing.c) · [PPSSPP MP4 module](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceMp4.cpp) · [Jpcsp MP4 module](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMp4.java)

## Change

The explicit resource lifecycle limits the number of active AAC contexts. `Exit` discards one context's decoder history and frees its slot for reuse. `TermResource` clears the pool and invalidates its remaining contexts. Callers that only use the earlier `Init` and `Decode` path may still open implicit contexts. These imports remain partial in the audit. Firmware error codes, guest work-memory effects and the behavior of terminating an occupied pool need verification on a PSP.

## Verification

- The new guest regression failed at the missing resource import on all three CPU backends. It now verifies pool exhaustion, preservation of guest memory on failure, alias-aware release, reuse, invalidation and reopening. Both the implicit path and a reused explicit slot produce nonzero PCM from the bundled synthetic clip.
- The unmodified `mp4timing.prx` ran through the normal headless loader with its bundled synthetic `sample.mp4`. JavaScript JIT, interpreter and Wasm each processed 300 of 300 video frames and decoded 432 AAC access units. Host tracing recorded success from all four setup and teardown calls. The initial trace hook used the source parameter name in the bundle after esbuild had renamed it. Selecting the function by its runtime name made the trace independent of that rename.
- A portable state captured with a full AAC pool and a live decoder resumed on all three backends. Each rejected a second context while full and reproduced all 4,096 bytes of the uninterrupted next PCM block before releasing and reusing the slot.
- A portable state produced with the `sceMp4` module from `68150646` resumed its implicit AAC context in each current backend. All three reproduced the saved continuation PCM and could still open a second implicit context.
- The production build, 1,178 unit tests and 12 serving tests passed. Five captured PSP MP4, MPEG and audiocodec tests matched on each backend.
- The six full JIT integration shards passed all 812 cases on the published implementation at `35833fae`, including `threads/scheduling/callcosts` and the WebGPU suites.
- The audit records 363 unregistered pairs, eight local placeholders and 43 partial implementations, for 414 pending pairs. Initialization moved from unregistered to partial. The explicitly reviewed exit and termination exports were previously omitted from the pending inventory because neither reference implements them.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
