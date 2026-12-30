# Apply PSP Ethernet link changes through the driver acknowledgement

## Problem

The receive-context regression set the interface's up flag directly. The `sceNet_lib` exports used to activate and deactivate an attached Ethernet interface still lacked HLE behavior.

## Change

Resolve the attached interface by name and serialize configuration with its existing command semaphore. Set the requested up bit and invoke the driver's callback in the calling guest thread under `SceNetSpl`. Update the running bit when the callback returns, release SPL and wait for `sceNetSendIfEvent` to supply the result. A repeated request for the current link state completes without another callback. An already-running promiscuous interface receives the flags request through driver ioctl command 5 with the original name and flags layout on the caller's stack. The receive-context regression now exercises link activation through the HLE export and a guest driver acknowledgement.

## Investigation notes

Returning from the driver's up or down callback left the native caller blocked on the completion semaphore. In the first exploratory probe, the subsequent down request ran against that unfinished operation. Sending the acknowledgement from a third guest thread confirmed that the second request waits on a different semaphore and starts only after the first command finishes. The provider returns the acknowledgement result even after the visible link flags have changed. The Wasm probe records compiled regions before syscall handoff, which can unwind before the host dispatch method returns. [PSP library export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet.prx_sceNet_lib.html).

## Verification

- The new guest tests failed before implementation on the missing configuration exports. They now cover lookup failure, flag ordering inside callbacks, a pending up command followed by down, driver errors, the flags ioctl and destruction while callers wait.
- The European Ridge Racer and Daxter providers match 29 observations each on the JavaScript JIT, interpreter and Wasm. The comparison invokes the original exports and the HLE syscall stubs with identical driver fixtures. Both configuration entries execute in compiled regions on Wasm.
- A portable save obtained while link activation waits for acknowledgement restores the command, interface and waiter. The restored caller receives the driver result. The same test preserves the network random stream.
- The web build, 1,755 unit tests and 14 server checks passed. Five PSP autotest fixtures covering Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and an event-flag wait passed on each engine.
- The pinned PPSSPP and Jpcsp audit reports 572 pending pairs and zero missing registrations in scope. These two exports were outside the pending count because the pinned references supply only placeholders.

The remaining generic interface command exports, device notice payloads and an interactive retail multiplayer session still need verification.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
