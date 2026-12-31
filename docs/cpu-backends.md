# CPU backends

The browser's **CPU backend** selector offers the interpreter, JavaScript dynarec and WebAssembly (Wasm) dynarec. JavaScript is the default. Changing the backend during play starts an emulator with the selected backend and resumes it from an in-memory snapshot. See the [developer console](developer-console.md) for runtime controls and timing diagnostics.

The player uses workers when cross-origin isolation, shared memory and OffscreenCanvas are available. The **GE worker** setting controls whether CPU and GE run together or separately. Automatic mode generally uses separate workers, with measured exceptions for games such as Type-0 disc 1 and Puyo Pop Fever on WebKit. `npm run serve` supplies the isolation headers for local development.

## WebAssembly dynarec

Explicit Wasm mode runs installed native Wasm blocks and uses the interpreter as its sole fallback. The interpreter reads live guest instructions while a region compiles, and also handles execution boundaries such as a resume inside an active branch delay slot. JavaScript host functions still implement HLE syscalls, memory-bus accesses and other hardware services.

The emulation worker discovers bounded regions on demand and queues likely callees from direct `jal` instructions. A separate compiler worker emits and compiles batches and returns modules for the emulation worker to install. Compatible regions use shared guest RAM directly. The Wasm memory bus handles configurations that require hardware accessors. Instruction-cache invalidation discards overlapping translations, and installation validates saved code against current guest words. If compilation stops after a failure, installed code remains available and the interpreter runs uncached instructions.

The compiler can reuse local profiles on executable boot and when restoring a state. Portable save states can carry an optional profile to seed compilation in a different browser. Profiles and reusable compilation artifacts are stored locally where the browser supports it. A first launch can still spend time interpreting and compiling. [Boot measurements](journal/2026-12-30-wasm-executable-boot-profiles.md) · [Portable restore measurements](journal/2026-12-31-portable-wasm-resume-profiles.md)

The operand audit validates 2,450 ordinary words and 2,129 delay-slot words in both the shared SIMD and memory-bus configurations. Hardware fixtures separately test control flow, scalar and vector results, CPU timing and cache effects. [Wasm operand audit](journal/2026-12-29-wasm-operand-coverage.md)

## JavaScript control flow

The JavaScript dynarec compiles a contiguous region from the current PC, up to 128 instructions or two local backward branches. A branch and its delay slot stay together. The compiler follows fallthrough and links branches within the region. A distant target is compiled on demand.

A call's return address or a cached entry normally starts a separate region. If a short loop crosses that boundary, the compiler keeps the loop together so each iteration can run in JavaScript without returning to the CPU dispatcher. A thread resuming at an uncached interior PC can still compile a short overlapping region. The cache tracks the extent of each region so a write followed by an instruction cache invalidation also discards overlapping translations.

The dynarec builds a control-flow graph from basic blocks, preserving the code that runs only on a taken branch. The relooper orders strongly connected components, emits single-entry cycles as native loops, and repeats that analysis inside loop bodies. Branch arms with private block sequences become `if`/`else` sections. Other forward edges use labeled blocks. A loop and `switch` dispatch only the remaining multi-entry components and exceptionally deep cyclic regions.

This historical comparison measures the JavaScript dynarec at `8903c41` against the structured relooper. Each column is the median of five alternating fresh-page runs of `compilerPerf.pbp` at its default 222 MHz setting, using the same headless Chromium and SwiftShader setup. Generated function counts and source size include the full page session. Wall time and long tasks cover the benchmark from the Cross press to the final score on the canvas.

| Metric | Previous relooper | Structured relooper |
| --- | ---: | ---: |
| Sample's overall score | 3,337 ms | 2,973 ms |
| Wall time | 4.08 s | 3.49 s |
| Total JS compilation | 191.2 ms | 188.5 ms |
| Generated functions with `switch` | 294 | 8 |
| Generated function source | 3.68 million characters | 1.93 million characters |
| Long tasks of at least 50 ms | 25 | 25 |

Wall time fell by 14.5% and the sample's score by 10.9%. Total compilation time and the number of long tasks stayed close to the baseline.

## Verification

Run `npm test` for the default JavaScript dynarec, `npm run test_interpreted` for the interpreter, or `npm test -- --wasm` for explicit Wasm. Wasm CPU tests check compiled execution, the interpreter fallback and zero generated JavaScript regions. The browser replays in the engineering journal also report first-use and warmed frame intervals, render settings and worker configurations.
