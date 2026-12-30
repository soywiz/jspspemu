# Run PSP network buffer release callbacks in interrupt context

## Problem

External network storage could have a guest release callback. In an interrupt the driver skipped it and freed the packet header immediately. The callback was therefore lost on direct release, concatenation and failure paths that reclaim a partial chain.

## Change

The network driver now uses the interrupt manager to run a release callback synchronously on the interrupted CPU state before reclaiming the packet header. The existing guest-thread continuation still allows a callback to wait and resume. During an interrupt the kernel rejects blocking operations and the interrupt dispatcher restores the original registers.

## Investigation notes

Running with the Wasm backend selected did not prove the interrupt code had compiled. In the loaded-disc fixture the kernel clock still had overdue startup events, so the dispatcher fell back while its available cycle budget was zero. The fixture now drains those events before raising its test VBlank. Both the handler and the guest release callback were observed entering compiled Wasm for the original driver and for HLE.

## Verification

- The guest regression failed on the previous commit because the callback count stayed zero. The test now registers a VBlank handler, checks the callback arguments and synchronous completion, and confirms that a semaphore wait returns the PSP interrupt-context error. It also checks the interrupted registers and verifies compiled execution under Wasm.
- The original Ridge Racer `ifhandle.prx` and HLE agree on external release during an emulated VBlank for `sceNetMFree`, `sceNetMFreem`, `sceNetMCat`, `sceNetMPullup`, `sceNetMPulldown`, `sceNetMPrepend`, `sceNetMCopym` and `sceNetMDup` on JIT, interpreter and Wasm. The comparison covered copy rollback, prepend exhaustion, the returned fragment and restored pool capacity. No physical PSP timing was measured.
- The production build, 1,643 unit tests and 14 local server tests passed. Eight captured PSP tests covering interrupt dispatch, VBlank, interrupt waits, virtual timers, nested callbacks, variable pools and Ad Hoc passed on each backend.
- The pinned audit reports 562 pending library/NID pairs and zero unregistered. The eight functions move out of the partial inventory in both firmware libraries now that their interrupt release paths have been verified.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
