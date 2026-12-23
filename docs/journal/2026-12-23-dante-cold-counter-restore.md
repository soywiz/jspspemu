# Keep system counters addressable across launches

## Problem

The post-intro Dante's Inferno save restored during the initial run. Another cold launch rejected the same bytes. Capturing the error stack inside the worker located the missing-object check in [decodeState](../../src/emu/persistent_state.ts). Comparing the saved anchor strings to the current bindings identified exactly one missing path, `/"threadManager"/"counters"`. The export table was intact. System counters existed at binding time only if idle accounting or a thread switch had already run.

## Change

Create the [scheduler counter record](../../src/hle/manager/thread.ts) before binding launch objects. Keep the lazy fallback for older saves without any accounting. This avoids relaxing validation for unrelated objects or changing the state version.

## Verification and limits

A [regression test](../../test/saveStateTest.ts) bound a launch after polling the counters and restored to a second launch without polling. It reproduced the error before the change and preserved the switch count after it. All 32 focused state tests, 616 unit cases, 11 server checks and the build passed. A fresh Chrome launch loaded the original unmodified slot 1 after the intro and presented at 4×. Other objects created at variable times could have a similar issue.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
