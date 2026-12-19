# Restore Wasm thread registers and compare Tekken warm-up

## Problem

Tekken reached the fight with the experimental Wasm backend and could save it. After opening a fresh session with the same backend, reloading the slot failed with `The saved WebAssembly memory is unavailable in this session.` The failed restore prevented a cold timing comparison.

## Change

With separate CPU and GE workers, Wasm keeps a private register memory for each PSP thread. The persisted state already recorded these memories, but the decoder could only reuse a memory that existed at launch. It now recreates memories for threads created later and uses their buffers for the restored integer and float register views. It still reuses launch-owned memories and reads the existing state format.

## Verification

- The new regression test failed before the change with the same error seen in the browser. After the change, all 253 unit tests and the build passed. The test verifies the integer and float views share the recreated buffer and that an existing memory retains its identity.
- Saved Lili's Story fight against Christie at 2× and reproduced the error after a fresh launch. With the new decoder, the same saved slot restored correctly and fighting resumed. The initial Story entry averaged 58.73 FPS over an 11-second interval of active fighting.
- Replayed that exact slot with the same separate workers. The JavaScript control retained the same register layout and disabled only Wasm loop generation in the benchmark. Instrumentation confirmed that it ran zero Wasm loops.

| Same saved fight | First 4 seconds | First 18 seconds |
| --- | ---: | ---: |
| JavaScript code generation, fresh session | 41.75 FPS | 55.22 FPS |
| Experimental Wasm, fresh sessions | 43.24–46.74 FPS | 55.44–56.50 FPS |
| Experimental Wasm, reload with warm code | 58.98 FPS | 59.22 FPS |

Wasm kept compiling ordinary JavaScript regions and accelerated only supported loops. The separate-worker benchmark reported zero direct Wasm accesses to guest RAM. The first 18 seconds differed by 0.22–1.28 FPS between the cold variants, comparable to variation across runs. Both were close to 59 FPS after the first eight seconds. V8 also compiles Wasm on first use and recompiles hot functions in the background. [V8 WebAssembly compilation pipeline](https://v8.dev/docs/wasm-compilation-pipeline)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

1. `Igual es el warming de js optimizando las funciones? Con webassembly ese warming sería menor?`
2. `Sigue`
