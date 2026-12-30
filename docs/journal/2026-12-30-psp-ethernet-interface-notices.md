# Read PSP Ethernet interface notices and dispatch their worker callback

## Problem

The interface driver could queue an event and signal a guest flag. The HLE lacked the public configuration exports to associate, inspect and drain that queue. Its network worker also handled only the idle form of the device callback.

## Change

Add the named interface MAC query and the exports to set and read the event flag and dequeue the next notification. These operations use the existing interface command semaphore and network lock. A nonzero flag registration preserves queued notices. Disabling delivery frees the queue and restores its tail pointer. Reading a notice returns both words in FIFO order and returns the node to the network pool. Empty and missing-interface queries preserve the output buffers.

The worker now dispatches the device callback for attached interfaces. The Ridge Racer provider calls the handler once per wake with the last interface record written to its worker scratch slot, or the initial idle value before there is an interface. The Daxter provider calls the handler once for each attached interface in attachment order, including interfaces with an empty notice queue. Normal notification values still come from the per-interface queue.

## Investigation notes

The first probe expected two posted events to produce one worker pass. The first event woke the waiting worker and cleared its wait bits. The second arrived while that worker was ready and left another bit pending. Both native providers therefore ran two passes. The probe also distinguished replacing a nonzero flag from disabling delivery. Only the latter cleared the old notices. [PSP library export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet.prx_sceNet_lib.html).

## Verification

- The new guest regression failed on the missing named-interface API before implementation. Both Ad Hoc versions pass on the JavaScript JIT, interpreter and Wasm. They cover named MAC reads, distinct callback arguments, custom event flags, FIFO payloads, empty reads and queue reclamation.
- Ridge Racer matched 58 observations and Daxter matched 57 on each engine. Both comparisons execute the original provider and the equivalent HLE guest syscall entry points. The Wasm probe confirms compiled execution of the four API entries and the guest device callback.
- A persistent save preserves a queued notice, its flag registration and a simultaneous link change. Reading the restored notice returns the original event and argument once.
- The web build, 1,761 unit tests and 14 server checks passed. Five PSP autotest fixtures covering Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and an event-flag wait passed on each engine.
- The pinned PPSSPP and Jpcsp audit reports 571 pending pairs and zero missing registrations in scope. Device callback registration leaves the pending inventory now that populated queues are covered.

The comparison covers the original modules and targeted guest fixtures. A complete retail multiplayer session and the remaining generic interface command exports remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
