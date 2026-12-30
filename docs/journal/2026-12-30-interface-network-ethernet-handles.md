# Ethernet interface handles and notifications

## Problem

The original Ridge Racer network worker can already receive frames through the emulated Ethernet queues. The firmware calls that register a device and hand it to the worker were still missing. The pinned Jpcsp entries mark those calls as unimplemented.

## Change

Create and destroy the guest Ethernet record and its two kernel command semaphores. Attach and detach post event bits on the interface's event flag. The guest worker consumes each notice and receives a kernel semaphore UID to acknowledge it. The calling guest thread stays blocked until that acknowledgement. Detach preserves queued frames belonging to other interfaces and drains the departing interface's transmit queue after acknowledgement. Wait release or interface shutdown removes the abandoned notice and semaphore.

## Investigation notes

Comparing the bundled `ifhandle.prx` with the original `pspnet.prx` distinguished the handle from its 0x140-byte Ethernet record. The original worker receives the record pointer and an acknowledgement UID in two guest output words. The PSP export catalog documents both library names for the notice readers. [Driver exports](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_driver.html) and [library exports](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_lib.html).

The generic promise continuation initially ran after the waiting caller was marked ready, leaving the acknowledgement semaphore visible for an extra scheduler turn. Cleanup now runs at the kernel semaphore wait's completion boundary. For the native comparison, status probes run on a separate guest thread so they preserve the suspended driver's PC and registers.

## Verification

- The new guest regression first failed at the unresolved create export in JIT, interpreter and Wasm. It now covers attach and detach notices, busy and missing notices, queue ownership, releasing the wait and restoring an in-flight acknowledgement from a save state.
- The original European Ridge Racer worker set up the guest Ethernet record and acknowledged attachment and detachment on all three engines. The HLE and original driver agreed on the device name, MAC, receive handler installation, eight-handle limit and release of the pool reservation.
- Build and unit suites passed. Nine captured PSP tests covering event flags, semaphores, the VPL, offline Inet and Ad Hoc passed on each engine.
- The pinned audit reports 564 pending pairs and zero missing registrations. These eight exports were outside that pending count because the reference entries are placeholders. Device command callbacks, real hardware timing and a complete multiplayer race remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
