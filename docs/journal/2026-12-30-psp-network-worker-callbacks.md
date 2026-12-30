# Dispatch PSP network worker callbacks and socket alerts

## Problem

The original Ad Hoc module imports six callback functions on all 16 surveyed discs. Without the matching guest provider, those imports resolved to placeholders. A shutdown also left the existing callout worker's UID registered after freeing its stack.

## Change

The socket alert path stores the guest handler and serializes callers with a kernel semaphore named `SceNetSlpque`. It runs the handler in the calling guest thread with the socket and flags, then returns the semaphore signal result. The network interrupt path uses a guest worker and event flag named `SceNetNetintr`. It combines repeated request 29 signals and calls the receive handler while holding `SceNetSpl`. Termination discards pending worker events and reclaims the worker UIDs, event flag and alert semaphore.

The original Ridge Racer PRX delivers event bit 8 with an idle argument of `-1` when no interface notice exists. The first Daxter comparison failed at that event. Disassembly showed that its worker drains a linked list and skips the callback when that list is empty. The HLE idle callback now follows the older behavior when the loaded Ad Hoc library reports 1.01. The fallback for 1.02 and an unknown revision waits for a real notice.

## Verification

- The regression failed before implementation on the missing callback registration. It now executes guest syscall stubs and MIPS handlers for both Ad Hoc revisions on the JavaScript JIT, interpreter and Wasm. It checks coalescing, lock contention, callback arguments, removal and shutdown.
- The Ridge Racer and Daxter comparisons each matched 49 observations on all three engines. The comparison runs the network provider PRX and then runs the fallback through the original Ad Hoc import stubs. It checks two callers contending for the alert semaphore, worker identity, empty device notices, replacement and cancellation. The comparison excludes elapsed time.
- A persistent save slot restores the pending receive event, registered callback and worker with two duplicate requests coalesced into one delivery.
- The web build, 1,740 unit tests and 14 server checks passed. Seven PSP autotest fixtures covering Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and deletion, event flag waits and alarms passed on each engine.
- The comparison against PPSSPP `29f0a23` and Jpcsp `00ac4d6` reports 576 pending pairs and zero missing registrations in scope. Four trace-verified exports leave the pending inventory. Both interrupt registration and signaling still have partial coverage.

Device notice payloads, dispatch of other request bits, the alternate Ethernet receive-context callback and physical PSP timing remain open. The tests execute the original modules and targeted fixtures. In-game multiplayer sessions remain unverified for this batch.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
