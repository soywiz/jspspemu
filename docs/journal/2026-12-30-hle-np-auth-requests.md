# Deliver asynchronous NP Auth failures and release guest requests

## Problem and change

Patapon 3 and Phantasy Star Portable 2 use the 36-byte NP Auth request record and each has a callback branch for negative results. The unresolved request imports prevented the games from reaching that branch. The pinned references recognize the callback layout and supply a synthetic ticket on their simulated path. [PPSSPP request layout](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.h) · [PPSSPP request handling](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp) · [Jpcsp request handling](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpAuth.java)

A valid request now reserves space in the existing Auth pool and returns a distinct ID. The guest callback receives that ID, the service-unavailable result and the caller's argument using the saved GP. A guest querying a pending or failed request receives its status with the ticket buffer preserved. Abort suppresses a pending completion. Destroy releases the allocation, and termination cancels outstanding requests. A pending notification survives a save-state restore.

## Verification

- The new guest regression initially failed on the unresolved import on all three engines. It now covers request validation, separate IDs for a shared callback, pool exhaustion, pending and canceled lookups, callback arguments and GP, teardown, and pending notification restore. An initial snapshot probe installed its test syscall stubs after capture. Installing them before capture made the restored test entrypoints valid.
- The original Phantasy Star Portable 2 (`ULES01439`) start routine at `0x08c28808` supplied its own request and callback at `0x08c289c8`. It set the failure flag after receiving `0x80550401`. The real abort and destroy routines suppressed a second callback and invalidated its request ID.
- Patapon 3 (`UCES01421`) ran its original NP startup at `0x089b7ac4`, request wrapper at `0x08a2d05c` and completion handler at `0x08a2ce1c`. With the game's startup reference set in the harness, it moved from pending state 1 to error state 2 with `0x80550401`. The original cleanup cleared both its ID and state. Both retail exercises passed on dynarec, interpreter and Wasm.
- The production build passed. The first unit run hit a timing failure in the unrelated silent camera microphone test. Running the suite by itself passed that case. The combined build after concurrent GPU commit `8ad9e791` passed 1,583 unit tests and 14 local server tests. Both retail exercises passed again on that build.
- PSP captures for NP Auth ticket parameters, nested and waiting-thread callbacks, HTTP, and GPU lines passed on all three engines on the combined build.
- The pinned audit contains 549 pending pairs and no missing runtime registrations. The destructor's local behavior is verified. Request creation, ticket retrieval and abort remain partial. Live authentication, physical firmware timing, exact validation errors and the firmware's internal pool charge remain unverified. The local model uses 64 bytes per request and a 1 ms emulated completion delay.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
