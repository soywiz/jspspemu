# Run Ethernet packet filters and release callbacks in network interrupts

## Problem

The receive path discarded protocol frames that needed a guest filter when the caller was already in an interrupt. Transmit dequeue skipped its filter in the same context. Transmit rejection and simulated loss freed packet headers without visiting auxiliary mbufs or invoking the external-buffer release callback.

## Change

The receive and transmit paths call the registered filter synchronously from an interrupt. The normal thread path retains the resumable guest callback. When a transmit packet is rejected or dropped, the shared mbuf release routine walks its owned buffers and can invoke external release callbacks. A saved continuation carries the dequeue state if a release blocks in thread context.

The two driver exports remain partial in the audit. Ridge Racer's original loss simulation starts at coarse guest-clock boundaries and uses a different random sequence. The HLE loss simulation and its timing still need separate review.

## Verification

- The original Ridge Racer `ifhandle.prx` and the HLE agreed in an emulated VBlank interrupt with the interpreter, JavaScript and Wasm. They queued an accepted frame, left a consumed frame with the caller, released a rejected receive frame and advanced past a rejected transmit packet. Both released the external buffer after forced transmit loss and returned the pool to the starting size. The Wasm probe observed all five compiled interrupt and callback entry points executing.
- The original driver did not drop the initial packet when invoked before the first guest-clock second. Advancing the same guest clock before configuring the 100-percent loss case made both paths take the drop branch. No firmware code was patched for that probe.
- The two focused regressions fail on the preceding implementation in each CPU mode. They pass with the change, including save and restore while a transmit release callback waits on a semaphore. The guest test preserves callee-saved registers across the interrupt-context syscall so the marker and callback result survive the PSP syscall register clobbering.
- Build, 1,648 unit tests and 14 server tests passed. Eight PSP autotests passed in each CPU mode, covering interrupt delivery, kernel waits, callbacks, variable pools and Adhoc. The Adhoc pair selector takes the host and client names and groups them into one test. The pinned reference audit still lists 562 pending rows and zero unregistered exports.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
