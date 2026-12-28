# Use the shared block compiler in the WebAssembly setting

## Problem

The browser’s WebAssembly setting selected the old single-loop compiler and allocated an ordinary shared RAM buffer. The faster linked Wasm blocks were available only under the JavaScript setting. The [CPU profile](2026-12-28-medievil-wasm-cpu-profile.md) showed that losing shared blocks, rather than spending time in old loops, explained most of the slow replay.

## Change

Allocate shared Wasm memory for the WebAssembly worker setting in fast VFPU mode. Initialize the shared block cache before generating the first dynarec region. When that cache exists, regions use the same JavaScript fallback as the hybrid JavaScript setting and stay free of older loop stubs. The legacy loop compiler still works on launches without the shared Wasm allocation.

## Verification

The worker unit regression selects the WebAssembly backend, warms a guest loop, and verifies that the shared Wasm dispatcher executes it with the expected registers and PC. It checks that no legacy loop is emitted. It failed before the change and passed with the other 62 Wasm unit tests.

Launched the same European MediEvil Resurrection save with the explicit WebAssembly setting in isolated Chrome. Both workers, fast VFPU and 4× internal rendering were active. The same analog replay covered 455 guest vblanks per run.

| Chrome run | Legacy WebAssembly | Shared Wasm blocks |
| --- | ---: | ---: |
| Normal pacing, cold | 16.57 FPS | 56.25–56.55 FPS |
| Normal pacing, after warmup | 17.02 FPS | 58.71–59.20 FPS |

The warmed legacy run invoked compiled Wasm loops 689,603 times. The runs with the linked block cache reported zero legacy loop invocations. The game used the same saved checkpoint in both configurations. Other scenes and browsers, and sustained performance during cold compilation, remain unverified.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
