# Ethernet interface control callbacks

## Problem

Ridge Racer's bundled network library uses the firmware interface exports to bring a device up and down, send interface commands, and start transmission. JSPspEmu could attach the device and signal the network worker, but those four exports were still unavailable.

## Change

Resolve the internal Ethernet record to its registered driver handle and call the device's guest routines. The start export appends the outgoing buffer before entering the callback. The ioctl export forwards the command and guest argument pointer. Guest callbacks run on the calling thread, can block in the kernel, and return their register result to the original caller. The callback frame is included in save states.

## Investigation notes

The original Ridge Racer driver accepts the Ethernet record at its library entrypoints and passes the outer handle to device callbacks. The original transmit helper takes packets from the user library's queue and calls the driver start export for each packet. Comparing both entrypoints located the two separate queue layouts and confirmed that start appends to the driver queue before calling the guest routine. The original driver preserves the callback's return register even when the caller ignores the result. [Driver export catalog](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_driver.html) and [library export catalog](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_lib.html).

## Verification

- The new guest regression first failed on the missing interface-up import in JIT, interpreter and Wasm. It now covers the callback arguments, queue ordering, an ioctl that blocks and resumes, and restoration from a save state taken during that callback.
- The European Ridge Racer PRX used its original transmit helper to enqueue two buffers through the driver callbacks. The original firmware and HLE paths agreed on transmit order, the interface-up and interface-down callback arguments and results, and the result of a command after a guest semaphore wait.
- Build and unit suites passed. Nine captured PSP tests covering event flags, semaphores, the VPL, offline Inet and Ad Hoc passed on each engine.
- The pinned audit reports 564 pending pairs and zero missing registrations. The eight exports implemented here were outside that pending count because the pinned reference entries are placeholders. Packet filter callbacks and a complete multiplayer race remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
