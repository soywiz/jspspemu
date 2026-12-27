# Measure an explicit register bounds check in generated JavaScript

## Investigation

The JavaScript dynarec already aliases `state.gpr` in generated regions. `CpuState` constructs the general-purpose register bank with exactly 32 `Int32Array` entries. A temporary benchmark inserted a minimum-length check after the register aliases. No source changes were needed for the benchmark.

## Verification

On Node 25.8.0 with V8 14.1, the median parse and first-execution times across 192 generated regions were 25.8 and 69.3 microseconds per region for the current generator. With the check they were 24.8 and 68.2 microseconds, within the variation between runs. In paired warmed runs through the production CPU executor, throughput fell by 1.8% with eight instructions per loop and 1.5% with 60. The measurements cover integer loops and do not establish throughput for games with memory accesses or HLE calls.

Placing `use asm` at the start of a generated region produced `Invalid asm.js: Unexpected token` in V8. The existing JavaScript code generator and WebAssembly backend are unchanged.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
