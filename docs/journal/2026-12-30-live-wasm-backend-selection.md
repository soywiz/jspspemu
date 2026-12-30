# Rebuild the Wasm instruction cache after a live CPU backend change

## Problem

A JavaScript CPU already running with shared RAM could switch to Wasm and retain the hybrid instruction cache. That cache was keyed by whether it used the memory bus, and both configurations used direct shared memory. The old cache compiled only the hybrid subset and left the selected Wasm compiler worker unused. On ordinary RAM, the JavaScript cache could already contain regions even though no native cache had been created. Those regions prevented Wasm demand compilation after the switch.

## Change

Distinguish the hybrid, shared Wasm and bus Wasm cache configurations. Reset old code and pending reservations before changing configuration. The JavaScript entry points also reconcile an existing cache when switching back. On ordinary RAM the Wasm dispatcher can use its own small memory for registers and tables while reaching the live guest memory through the existing bus. Existing guest RAM, cache contents, PC and registers remain available to the new backend.

## Verification

- The shared-memory regression reproduced the reused hybrid cache before the fix. With the new cache key alone, the ordinary-memory path still gave no demand compiler requests because the old JavaScript region remained recorded. Clearing the region table when the new cache is selected fixed that path. The regressions execute a guest syscall before and after the switch, check native Wasm execution after the worker flushes and return to JavaScript. They cover normal and asynchronous entry points. Wasm generates zero JavaScript regions.
- An opcode sweep compiled 2,496 of 2,538 sampled cases in both shared and bus configurations. The other cases use six instructions without interpreter semantics in this emulator. The checked-in test exercises representative operands of every implemented instruction and checks shared SIMD, a scalar configuration and bus compilation. Separate execution tests still check register and control state. This sweep does not exhaust encodings or establish complete PSP hardware behavior.
- The production build passed. All 1,684 unit tests and 14 local server tests passed. Six PSP branch, delay-slot, cache and VFPU cases passed with Wasm and again with the interpreter. The focused integration output needed to be inside the isolated worktree to resolve its local `ws` dependency. The server tests passed with localhost access enabled after the sandbox rejected the first bind.
- In headless WebKit the browser player resumed the cube demo through JavaScript, Wasm, interpreter and JavaScript again. This passed with split workers and with main-thread emulation. The split mode reported a live compiler worker while Wasm was selected. This verifies the player flow alongside the live-core tests. Installed Safari and sustained game performance require separate measurements.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
