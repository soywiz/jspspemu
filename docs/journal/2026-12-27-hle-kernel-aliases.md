# Kernel and firmware import aliases

## Change

- Added 12 cross-library exports that reuse the same `NativeFunction` objects as their canonical libraries. They cover exit callbacks and game exit, kernel memset, thread stack checks, clock and cache calls, interrupt context and volatile-memory locking. Existing exports take precedence if a library has its own NID.
- Added the 6.60 subinterrupt-disable NID and five user-memory firmware NIDs to the existing handlers. `sceKernelTotalMemSize` now reports the configured user partition size.

## Verification

- Four guest syscall tests failed before the change on missing aliases or NIDs. They pass afterward on both the JavaScript JIT and interpreter. The tests verify handler identity, shared memory block UIDs, and guest results for time, memory, and interrupt calls.
- PSP autotests `modules/loadexec/loader`, `sysmem/kernel/partitions`, `sysmem/querymeminfo`, `power/volatile/trylock`, and `threads/callbacks/intrnotify` passed in both backends. Build and the 742-test Node unit bundle passed.
- The 19 registered NIDs reduced the pinned unregistered candidate list from 878 to 859. The already registered power-lock and power-tick methods were not used as sources for new kernel aliases because these methods do not model the power-lock state.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
