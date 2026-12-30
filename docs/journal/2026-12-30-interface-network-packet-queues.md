# Interface network packet queues

## Problem

Ridge Racer's bundled network library starts a guest worker that waits on an event flag and drains Ethernet packets from `ifhandle.prx`. JSPspEmu had a transmit dequeue operation but lacked the receive queue and its initialization, completion and shutdown paths.

## Change

Initialize the receive queue with the worker's event flag. Ordinary Ethernet packets retain the interface pointer and get the appropriate broadcast or multicast flag before entering the queue. The library dequeues them in arrival order, and shutdown returns remaining buffers to the allocator. The transmit path can prepend buffers, detach and signal when it dequeues, and post completions through the interface's semaphore.

## Investigation notes

The original PRXs distinguish the global receive queue (`0xE440A7D8`) from the transmit queue associated with a handle (`0xE2F4F1C9`). Both use the packet link at offset 4 and preserve the fragment link at offset 0. The worker waits for receive bit 4 and transmit bit 8. Running the worker's setup as a single synchronous call initially stopped during interruptible kernel thread creation. Stepping that thread through the guest scheduler's clock and busy-work boundaries let the original worker reach its event wait. Direct captures also showed that the shutdown export leaves the return register unspecified.

## Verification

- The new guest regression first failed at the unresolved initialization import on JIT, interpreter and Wasm. It now covers the two receive aliases, packet order and flags, transmit queue words, semaphore completion, and draining the queue.
- On all three engines, the European Ridge Racer network PRX started its original guest worker and moved two injected Ethernet packets to its receive callback. The HLE and original `ifhandle.prx` paths agreed on delivery order, flags, send completion word and the number of bytes released after shutdown.
- Build and unit suites passed. Eight captured PSP tests covering event flags, semaphores, the VPL, offline Inet and Ad Hoc passed on each engine.
- The pinned audit reports 564 pending pairs and zero missing registrations. Six partial entries now track the remaining device registrations and firmware protocol hooks. An in-game race and physical hardware timing remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
