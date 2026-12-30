# Emulate network channel waits and the Ad Hoc semaphore

## Problem

The original Ad Hoc module in 16 discs imports a shared network lock, channel waits and wakeups. The pinned references leave several of these operations as placeholders. Ridge Racer's original network PRX showed that the channel is a 32-bit key and that a waiting owner gives up the network lock until it can resume.

## Change

The internal lock uses a real FIFO `SceNetSpl` kernel semaphore. Acquiring it returns one, and entering again from the owner returns a zero token that preserves ownership. Channel sleep supports microsecond and 10 ms tick imports. Wake signals current sleepers on the exact key. A sleeping owner reacquires the semaphore before receiving its result.

`sceNetThreadAbort` interrupts a channel wait with PSP errno 4. An abort before sleep or during lock reacquisition remains pending until consumed. Network termination cancels sleepers and deletes the semaphore. The new fallback imports still give a loaded guest export priority.

The pinned-reference inventory now has 580 pending pairs and zero missing registrations within its comparison scope. Lock, unlock and wake are verified. Both sleep imports and the public abort remain partial. Their firmware thread record layout, hardware timing and uncommon wait release paths remain open.

## Verification

- The new MIPS syscall regression failed at the lock import on all three CPU backends before the implementation. It now covers the semaphore UID, nested token, multiple waiters, exact 32-bit channel matching, timeout, abort and shutdown.
- The European Ridge Racer PRXs supplied the native implementations and four authentic Ad Hoc import stubs. The tick wrapper and public network calls also ran through guest MIPS stubs. Each of the JavaScript JIT, interpreter and Wasm runs matched 35 observations, including an abort while the woken thread was still waiting for the lock.
- The European Daxter PRXs matched the same 35 observations on the JavaScript JIT.
- The manual probe initially treated the return PC as completion when a syscall in a jump delay slot suspended the caller. Checking the live wait first distinguished a blocked PSP thread from a completed call.
- Seven PSP autotest fixtures covering FIFO, priority, wait, delete and cancel semaphore operations and Ad Hoc termination and paired Matching passed on each backend.
- The portable save test restored a timed channel sleep and a pending abort while a thread was waiting to reacquire the saved semaphore. The web build, 1,722 unit tests and 14 server checks passed.
- The original module was exercised through its exported calls and import stubs. A full retail race and physical PSP timing remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
