# Wait on the PSP network thread record semaphore

## Problem

Both retail network libraries wait on the per-thread semaphore while sleeping on a channel. The previous fallback queued those sleepers directly, so the kernel reported no semaphore UID. The original Ad Hoc module also imports a callout whose delay is measured in microseconds.

## Change

Registered sleepers now use the semaphore in their thread record. The guest record exposes the channel while it is queued and a timed sleep gets a kernel alarm. Wake by thread UID and channel, broadcast wake and record abort follow the behavior of both retail variants. A sleeper that held SceNetSpl reacquires it before returning, including when a guest explicitly releases its kernel wait. The original regression for manual release reached the return PC before the lock was available. Completing the semaphore waiter through its normal handoff restored the original ordering.

The microsecond callout export uses the shared callback dispatcher and the kernel's minimum arming delay. The pinned inventory has 580 pending pairs and no missing registrations within its comparison scope. The microsecond callout now has working behavior and remains partial because its firmware list links and physical timing are unverified. The sleep timeout uses an emulator notification within the exposed alarm record. Its private guest handler address and queue links remain unmodeled.

## Verification

- The new MIPS syscall regression initially reported zero as the wait UID in each backend. It now checks the record semaphore, exact channel and UID selection, abort flags, timeout expiry and cancellation, raw callout units, manual wait release and resource cleanup.
- The European Ridge Racer and Daxter discs supplied native network implementations and original Ad Hoc import stubs. Each matched 42 observations on the JavaScript JIT, interpreter and Wasm, including the wait UID, alarm handle and context pointer, wildcard wake, microsecond callback argument and reacquisition of the network lock after a kernel wait release.
- A portable slot written with published `d8f38921` restored on all three current CPU backends. Both public and record abort woke the old shared-queue sleeper, and its next wait used the record semaphore. The current portable state fixture also checks the saved semaphore and alarm of a timed sleeper.
- The web build, 1,732 unit tests and 14 server checks passed after rebasing onto the GE clipping change. Seven PSP autotest fixtures covering alarm delivery, pending alarms, cancellation, callback wait release, semaphore status, Ad Hoc termination and paired Matching passed on each CPU backend.
- The original module probes exercise its network exports and import stubs. A full retail match and physical PSP timing remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
