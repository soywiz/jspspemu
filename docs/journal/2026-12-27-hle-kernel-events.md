# Kernel system events and suspend callbacks

## Change

- Ported five `sceSysEventForKernel` NIDs and four `sceSuspendForKernel` callback NIDs. System events use the guest handler list and type mask, track whether the current entry is busy, and report the handler that returned an error when dispatch is allowed to stop early. Suspend and resume use separate sets of 32 registered slots.
- Updated guest callback interop to set the captured `$gp` and retain the guest return value while restoring the caller's registers. Reused the current error constants for duplicate and missing handlers.

## Verification

- Four guest syscall tests failed before the port on missing imports. They pass afterward on both backends, including event filtering, negative callback results, caller `$gp` restoration, and null-address removal of suspend slots.
- PSP autotests `cpu/vfpu/vbranch_hazard`, `threads/callbacks/check`, `threads/callbacks/recursion`, and `power/volatile/trylock` passed on the JavaScript JIT and interpreter. The project interpreter command and the 732-test Node unit bundle passed.
- The pinned audit reports 889 unregistered candidates. The new NIDs are `36331294`, `68D55505`, `AEB300AE`, `CD9E4BB5`, and `D7D3FDCD` for system events, and `0AB0C6F3`, `8F58B1EC`, `91A77137`, and `B43D1A8C` for suspend and resume callbacks.

## Remaining risks

The checked-in PSP fixtures cover adjacent callback and scheduling behavior. The new synthetic guest programs verify event dispatch. Firmware behavior for a callback that attempts to wait, and the relative order of callbacks registered by different system modules, remain unverified.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
