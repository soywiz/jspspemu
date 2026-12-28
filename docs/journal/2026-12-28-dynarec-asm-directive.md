# Check asm.js validation on a generated CPU block

## Investigation

The JavaScript [function generator](../../src/core/cpu/cpu_core.ts) already binds `state.gpr` to a local once per block entry. `CpuState` creates a fixed-size 32-element `Int32Array`. A length check inside the generated block would repeat that check on each entry. The generated body also uses JavaScript object fields and method calls for state, memory and the cycle budget. An [asm.js module](https://asmjs.org/spec/latest/) requires a different layout with typed functions, heap views declared in the module and explicit imports.

## Verification

- On arm64 Node.js 25.8.0 with V8 14.1, used a real block emitted by the generator for 64 `addiu` instructions, `jr ra` and its delay slot. V8 rejected `"use asm"` both alone and on either side of `"use strict"` with `Invalid asm.js: Unexpected token`. V8's native inspection returned false for all three variants and true for a valid asm.js module. Each variant completed the expected guest register update and exit.
- Alternated the baseline and a `gpr.length < 32` guard 13 times after warming up. The median for 400,000 entries was 56.69 ms before the check and 57.24 ms with it. These ranges overlapped. Constructing and executing 240 distinct generated functions took a median of 12.87 ms and 13.93 ms, respectively. The second measurement includes the first call as well as JavaScript compilation. Both measurements use a synthetic CPU-only workload.
- The measurements support retaining the current JavaScript block shape. The existing [Wasm block compiler](../../src/core/cpu/cpu_wasm_blocks.ts) already emits typed instructions directly. V8 translates valid asm.js modules to WebAssembly after validation. [V8 asm.js validation](https://v8.dev/blog/v8-release-61)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
