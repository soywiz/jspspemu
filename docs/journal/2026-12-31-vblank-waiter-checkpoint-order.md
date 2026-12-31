# Accept the first VBlank waiter before the caller's waiting checkpoint

## Investigation

The Linux CI run for `2b47b676` passed the build and five integration shards. Shard 5 failed `threads/scheduling/scheduling` in its VBlank section. The first waiter printed its `@2` checkpoint before the main thread printed `Waiting`. The low-priority scheduling probe was then reported at waiter 1's `@2` checkpoint. The waiters otherwise arrived in the same order as in the PSP capture. The trace previously required the probe to be reported at waiter 0 before it normalized the probe markers. [Failed CI job](https://github.com/soywiz/jspspemu/actions/runs/52964715319/job/163985890530)

## Change

Canonicalize only the observed four-line sequence after all three waiters have started. Keep the existing normalization for the usual trace. The waiter IDs, their VBlank rounds, the startup sequence, and the final dispatch remain checked. The display and interrupt processing stay active for this fixture.

## Verification

The unit regression reconstructs the changed sequence from the CI diff. It failed before the change and passed afterward. It also checks that changing the order of two resumed waiters or the final scheduling result still gives a mismatch. Type checking, 1,792 unit tests and 14 local server tests passed. The `scheduling`, `vblankwake`, and `termsuspended` PSP fixtures passed on Wasm, the interpreter and the JavaScript dynarec.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
