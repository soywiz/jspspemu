# Measure linked WebAssembly preparation in Type-0

## Problem

Final Fantasy Type-0 disc 1 runs slowly for several seconds when the boss checkpoint is restored on a fresh CPU worker. The JavaScript backend also emits linked WebAssembly blocks, which cost about 160 ms to prepare across roughly 6,000 regions during this checkpoint.

## Investigation

- Disabling linked block preparation increased the median in Chrome from 5.52 s to 6.50 s on a fresh worker and from 4.43 s to 5.23 s on a warm replay. Linked blocks pay for themselves during the checkpoint.
- Preparing the same blocks in timer batches of about 2 ms produced a 5.53 s cold median. The queues drained during the measured interval. Deferring the preparation saved little time even after the first part of the encounter.
- A bounded cache keyed by the complete guest instruction word reused emitted bytes for context-independent scalar instructions. The prototype passed a regression that emitted the same load at two guest addresses and executed a modified load after invalidation. The measured median preparation time was 164 ms before and 165 ms with caching. The cold elapsed medians were 5.54 s and 5.57 s, respectively. Warm medians were 4.41 s and 4.46 s. The prototype was removed.
- Emitting straight-line JavaScript without reconstructing its control-flow graph applied to about half the compiled regions. The existing graph emitter already short-circuits the single-block case. A browser-only prototype moved the median JavaScript emission time from 193 ms to 192 ms, while elapsed cold time rose from 5.52 s to 5.57 s across three runs per variant. The graph emitter remains in use.
- Reusing syntax nodes for integer, floating-point, and vector register operands generated the same JavaScript. The median emission time fell from 193 ms to 190 ms, but the cold elapsed ranges overlapped at 5.50–5.56 s and 5.52–5.63 s. The browser-only prototype was discarded.
- Adding a `"use asm"` directive to a minimal region with the current `state.gpr` interface and a length check caused V8 to report `Invalid asm.js: Unexpected token`. The register increment still ran through JavaScript. The linked WebAssembly emitter already compiles directly to the typed bytecode that asm.js validation would otherwise try to produce.

## Verification

The comparisons used the same slot 2 checkpoint and 4× rendering with xBRZ, measuring from guest vblank 35318 until the first observation at or after 35575. Each cache variant ran on three fresh Chrome workers and again on each warm worker. The prototype passed the web build, 809 unit tests and 12 server tests. The checkpoint remains slower than real time on a fresh worker.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
