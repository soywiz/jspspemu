# Deliver Ad Hoc Control events on the guest worker

## Problem

Ad Hoc Control callbacks ran on the next runnable game thread. The registered callback therefore borrowed an unrelated stack and priority. A blocking import could yield inside the callback with nowhere to resume its guest code.

## Change

`sceNetAdhocctlInit` now creates a guest worker with the requested stack size and priority. It dispatches handlers in event order, passes the registered argument and uses the registering thread's global pointer. A handler can wait while later handlers stay queued. Termination clears queued work and lets a handler that calls Term finish returning before freeing its own worker. Save states made before the worker was added keep their existing dispatch path until they open another control session.

The original Ridge Racer PRX forwards the Init priority and stack size to `sceKernelCreateThread` and starts that thread. The original Init returned the unresolved import error at its Ad Hoc authentication library dependency in the local probe. The worker evidence comes from the original guest instructions. PPSSPP and Jpcsp each start a dedicated guest thread. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNetAdhoc.cpp#L2100) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetAdhocctl.java#L774)

## Verification

- The preceding implementation failed the new worker assertions across all three CPU modes. The 39 focused tests now pass. They check a nested guest import, the worker UID and stack, the registered global pointer, and a waiting handler that resumes after loading a save state. The second queued handler finishes by calling Term.
- Metal Slug XX booted its European disc and called Init and AddHandler through its own imports on interpreter, JavaScript and Wasm. Invoking the game's existing Scan import produced event 3 on its registered callback at priority 20 with a 19,456-byte worker stack. The probe did not enter the multiplayer menu or attempt a retail match.
- Build, 1,652 unit tests and 14 local server tests passed. Six PSP autotests passed in each CPU mode. They cover control edge cases, matching, standalone scan state, paired discovery, scan records and matching order.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
