# Preserve installed Wasm code after a compilation failure

## Problem

A failed local Wasm compilation disabled the whole block cache, including already installed code. The resulting interpreter fallback also left the Wasm failure counter unchanged. An individual compile failure could therefore slow all subsequent guest execution and still appear as zero compilation failures in diagnostics.

## Change

Keep dispatching installed code after compilation stops. Release queued work and uninstalled entry reservations. The interpreter handles uncached PCs and skips speculative region scanning while compilation is disabled. Normal guest instruction-cache invalidation still retracts installed code. Record a fatal code-generation failure once for the affected cache. The existing recovery from a compiler worker disconnect still tries local Wasm compilation first.

Updated the CPU backend documentation to describe explicit Wasm, live backend switching, the compiler worker and binary resume profiles.

## Verification

The regression installs a block, forces the next local WebAssembly compilation to fail, and dispatches the original block again. The old implementation failed the second dispatch. The corrected behavior keeps the original block usable, interprets the missing block, records one Wasm failure and zero generated JavaScript regions, and invalidates the installed block on the normal cache path.

The production build, all 1,804 unit tests and 15 server tests passed. Six selected PSP cases passed in both Wasm and the interpreter, covering branch delay slots, instruction cache, LSU, VFPU, vblank wakeup and texture rendering. An initial interpreter selector used the wrong directory for the vblank test. The corrected selection passed all six cases. The build job and six CI integration shards also passed. [GitHub Actions run](https://github.com/soywiz/jspspemu/actions/runs/52992644504)

A full local Wasm run passed 839 of 840 integration cases. The remaining paired networking test, `ptpsegments`, observed seven separate receive chunks and one coalesced chunk where the expectation required eight separate chunks. A rerun with just the host and client cases passed. The intermittent receive boundary is still unverified under full-suite load.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
