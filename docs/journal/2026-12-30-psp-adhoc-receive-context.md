# Deliver filtered PSP Ethernet packets through the Ad Hoc receive context

## Problem

The original Ad Hoc module uses two `sceNet_lib` imports to register and remove the callback that selects its receive queue. The driver already ran the guest filter, but the HLE network worker had no path from an accepted packet to the callback-selected queue.

## Change

After the existing driver filter accepts a packet for an attached local interface, the HLE worker can dispatch it under `SceNetSpl`. The selection callback receives the interface record, the original mbuf and an output pointer for its queue. The worker appends to the guest queue in FIFO order and coalesces reader notifications. A full queue counts the drop and releases the mbuf, including its guest external-buffer release callback. A negative selection result transfers ownership to the selection callback. Unregistering drops pending packets when the worker processes them. The original guest-configured driver event flag continues to select the original receive path when present.

## Investigation notes

The first native queue probe reported zero accepted packets even though the callbacks ran. Inspecting its assembled code showed that the fixture encoded a 32-bit queue pointer with a 16-bit `li`. Using explicit `lui` and `ori` exposed the expected queue links, length limit and drop count. The Daxter detach path also required a valid device-notice callback during the probe. With that handler installed, both original modules completed the same lifecycle comparison. [PSP library export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet.prx_sceNet_lib.html).

## Verification

- The new guest regression failed on the missing registration import on all three engines. It now covers the filter gate, FIFO links, a coalesced reader notification, overflow and its external release callback, transferred ownership and removal while a packet is pending.
- The European Ridge Racer and Daxter providers match 36 observations each against the original Ad Hoc import stubs bound to HLE. The comparisons use the JavaScript JIT, interpreter and Wasm, with compiled execution of the register, unregister and selection entries confirmed for Wasm. They run local synthetic frames through the driver filter and mark the attached test interface up in guest memory.
- The persistent save test resumes a selection callback blocked inside a guest semaphore wait. The original mbuf reaches the restored queue once after the callback returns.
- The web build, 1,752 unit tests and 14 server checks passed. Five PSP autotest fixtures covering Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and an event-flag wait passed on each engine.
- The comparison against PPSSPP `29f0a23` and Jpcsp `00ac4d6` reports 572 pending pairs and zero missing registrations in scope.

The interface configuration exports that drive link state and the low-level device notice payloads remain open. The verification covers the original modules and targeted fixtures. A complete retail multiplayer session remains unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
