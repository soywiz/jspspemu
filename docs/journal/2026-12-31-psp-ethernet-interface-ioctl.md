# Send and poll PSP Ethernet interface commands

## Problem

Guest network modules could use the named interface helpers, but the generic command entry points and their nonblocking completion path were missing.

## Change

The generic entry point reads the 32-byte guest request and handles flags, MTU, hardware address, event flag registration and notice dequeue. Requests use the existing interface semaphore and guest driver callbacks. Blocking commands wait for the driver result. A successful nonblocking command reserves the interface until the guest calls the completion export, including when a query completes immediately. Setting the event flag or its mask to zero reclaims the queued notices.

## Investigation notes

The first probe expected the completion call to wait. Both original providers polled the acknowledgement semaphore and returned `0x80410181` while the driver response was pending. They preserved the output buffer and the interface reservation. On success they wrote the raw driver result separately from the syscall return value. The MTU request passed the original buffer to driver operation 1. [PSP library export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet.prx_sceNet_lib.html).

## Verification

- The new command regression fails with the original HLE because the generic export is absent. The zero-mask regression also fails with the original HLE. Both pass with the change.
- Ridge Racer and Daxter each matched 55 observations per backend. The probe compared the original provider with guest syscall entries on the JavaScript JIT, interpreter and Wasm and confirmed compiled execution of both entries and the driver callback on Wasm.
- The save-slot test restored a command reserved by a nonblocking caller. A subsequent driver acknowledgement supplied a new result, and the completion call returned that result through the restored guest buffer.
- The web build, 1,764 unit tests and 14 server checks passed. Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and an event-flag wait passed on all three engines.
- The pinned PPSSPP and Jpcsp audit lists 572 pending pairs and zero missing registrations in scope. The inventory now tracks `sceNet_lib/0x13A8B98A` as partial. The additional command numbers and protocol-specific handlers remain open. The completion export `0xEA42B353` is verified for the exercised providers and command subset.

The probes exercise the original network modules and targeted PSP autotests. A complete retail multiplayer session remains unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
