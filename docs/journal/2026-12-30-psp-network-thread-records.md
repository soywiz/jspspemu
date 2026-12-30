# Emulate per-thread records used by PSP network libraries

## Problem

The original Ad Hoc module in 16 discs imports thread entry and exit. It uses those calls to keep an errno, wait semaphore and reference count for each guest thread. Pins obtained by other network callers must also prevent the public `sceNetFreeThreadinfo` call from reclaiming a record.

## Change

Eight `sceNet_lib` exports now allocate, look up, pin, unpin, inspect and release the records. The network pool accounts for the record allocation and the guest list links track adjacent records. Nested entry clears errno and reuses the record. Inet uses the same errno while an explicit thread record exists. Free rejects pinned records, cancels their callout and reclaims their pool block and semaphore. Network termination also releases live records.

Two on-disc layouts share the same `sceNet_Library` version. The 100-byte layout paired with Ad Hoc 1.01 deletes its wait semaphore on the last leave. The 96-byte layout paired with Ad Hoc 1.02 retains its semaphore until free. The first Ridge Racer probe matched the 100-byte layout. Daxter disagreed at the active counter. Its PRX showed that it allocates 96 bytes and only tracks the reference count. A scan found the 1.01 pairing on two discs and the 1.02 pairing on fourteen. HLE selects the layout when allocating each record and retains that choice in save states.

## Verification

- The original regression failed at the missing record lookup on each CPU backend. Both layout cases now exercise guest syscall stubs and check pool exhaustion, nested lifetime, linked records, errno, a freed record's alarm cancellation and termination.
- The European Ridge Racer and Daxter discs supplied native network exports and two original Ad Hoc import stubs each. The native and HLE paths matched 50 observations per disc on the JavaScript JIT, interpreter and Wasm.
- The portable save test restored the record, its errno and semaphore alongside a pending network wait. The web build, 1,728 unit tests and 14 server checks passed. Six PSP autotest fixtures covering per-thread errno, Inet calls, Ad Hoc termination and paired Matching, Ethernet and semaphore status passed on each backend.
- The pinned-reference inventory has 580 pending pairs and zero missing registrations within its comparison scope. The ledger records the confirmed lookups, pins, errno operations, busy check and thread leave. Entry and public free remain partial.
- The optional error output described for later `sceNet_Library` providers remains unverified. Inet keeps its existing per-thread fallback when there is no explicit local record. HLE still uses the shared channel wait queue for sleeps. A full retail match and physical PSP timing remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
