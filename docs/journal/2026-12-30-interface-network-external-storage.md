# Release external PSP network storage in the guest thread

## Problem

The network buffer routines returned inline allocations to their pool, but a shared external allocation could remain linked to a freed packet header. The last owner also needed to run a guest release callback before returning its header to the pool. Releasing auxiliary buffers handled only one level of nesting.

## Change

The release code now unlinks headers from the circular ownership list and deals with external storage only at its last owner. It frees storage owned directly by the pool or calls the registered guest routine with the storage address, opaque argument and size. The callback runs in the caller's thread and may block. The saved continuation preserves the remaining chain, nested auxiliary buffers and the return value. Concatenation resumes after the callback, and failed prepend uses the same release path.

## Investigation notes

An initial browser-independent guest regression attempted to start another syscall through a fixture still bound to the callback CPU state after restoration. The restored caller resumes its original CPU state when the callback returns. Rebinding the fixture to that state exercised a second callback successfully. The first PSP autotest invocation used a nonexistent callback case. The captured `afterwait` and `nested` fixtures cover the intended behavior.

## Verification

- The new guest test failed against the previous commit when the remaining owner's links still referenced a freed header. It passes on JIT, interpreter and Wasm, including a semaphore wait inside the release callback, save and restore while blocked, and a second callback during concatenation.
- The original `ifhandle.prx` from the Ridge Racer disc and HLE agreed on shared ownership, nested auxiliary release, pool-owned storage, callback arguments, concatenation and callback execution when prepend cannot allocate. The original `pspnet.prx` queue drain still returned all four HLE allocations to the pool on each backend.
- The production build passed. The full unit suite passed 1,625 tests and 14 local server tests. Eight PSP cases covering callbacks, semaphores, variable pools, offline Inet and Ad Hoc passed on each backend.
- The inventory still reports 570 pending library/NID pairs and zero unregistered. Callback execution from a hardware interrupt is unsupported, so the existing partial entries retain that status. The tests did not exercise a multiplayer race or physical interrupt timing.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
