# Kernel DMA operations

## Problem

`DmacManForKernel` imports could not allocate, queue or monitor DMA operations. The recovered code copied bytes when the guest called sync. A queued operation could otherwise remain pending indefinitely.

## Change

- Restored all seven recovered NIDs with a 32-entry kernel pool, descriptor validation, allocation reuse and completion callbacks. Physical and kernel aliases identify the same operation.
- Enqueue schedules a transfer on the guest clock. Sync can poll, wait indefinitely or time out independently of that transfer. Copy completion handles incrementing and fixed endpoints and invalidates the written data range. The guest callback receives the original operation pointer and the registered argument and global pointer.
- The model serializes operations over one lane using the existing user DMA bandwidth estimate. Hardware channel assignment, priority, status flags, interrupt context and MMIO transfers still need verification. Jpcsp `00ac4d6` marks linked descriptors, cancellation and DMA channel controls as unimplemented; those NIDs remain unresolved.

## Verification

- Four guest-stub regressions failed on missing imports before the change and passed on both the JavaScript JIT and interpreter. Cases cover pending versus completed data, callback arguments and registers, descriptor bounds, timeout without cancellation, fixed-address transfers and queue order. The guest-clock test exits host idle explicitly before driving deadlines.
- All 757 Node unit tests and the `dmac/dmactest` and `misc/dcache` paired PSP fixtures passed. The PSP fixtures exercise existing user DMA and cache entry points. No hardware-output fixture for the seven kernel imports was present in the pinned catalog. `npm run build` and `git diff --check` passed.
- The reference audit leaves 818 missing candidates. Of the 235 entries from the recovered addition list initially absent on current main, 42 remain unresolved.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
