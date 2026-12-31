# Stop emitting invalidated Wasm batches

## Problem

The compiler worker already skips invalidated requests on arrival. If the CPU invalidates a request after it begins, the worker still decodes and emits its remaining regions. It also starts engine compilation for each completed module, delaying the next request.

## Change

Check the existing shared cancellation flag between regions and before starting each new engine compilation. A cancelled request discards its pending output and consumes the completion or rejection of modules the engine already started. The worker keeps its existing checks before accepting a request and before publishing or caching its result.

## Verification

- The regression cancels a batch after two colliding regions have emitted bytes for separate modules. The old compiler emitted all four regions. The updated compiler stops at cancellation, returns no modules for that request, and compiles a replacement on the same instance.
- In five headless trials per engine, the browser worker started the first of 24 modules and then the main thread set the shared flag. The old worker started all 24 modules. The updated worker started only the initial module. All replies for aborted work were empty and all replacement modules arrived with the expected entry.
- From invalidation to the replacement reply, desktop WebKit measured 3.96–4.14 ms before and 0.52–0.60 ms after. Chromium measured 2.44–2.88 ms before and 0.45–0.61 ms after. These are isolated compiler-worker timings for that cancellation sequence.
- The production build and all 1,823 unit tests passed. Six selected PSP integration fixtures passed with Wasm and with the interpreter.
- Restored the Armored Core 3 Portable streets checkpoint twice in each headless engine at 4× with xBRZ. All four 360-vblank replays presented 178 game images with zero JavaScript dynarec compilations or Wasm failures. Warm runs presented about 29.65 FPS. The first restore still had a presentation gap of about 100 ms in WebKit and 112 ms in Chromium.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
