# Resolve local Ethernet interfaces and share the PSP network random stream

## Problem

The original Ad Hoc module imports two `sceNet_lib` functions for selecting a local Ethernet interface and choosing ephemeral socket ports. The first resolved to a placeholder. The second had a standalone implementation under `sceNet`, but the import under `sceNet_lib` was missing.

## Change

Interface lookup accepts a six-byte MAC and returns the first matching attached guest record in attachment order, or zero. The driver updates the lookup when the attach or detach semaphore completes and removes destroyed records. When the driver has no explicit event flag, the HLE network worker acknowledges device transitions under `SceNetSpl` using its own event flag. The guest-configured event flag still sends transitions to the original provider when one is present.

Both libraries share the network generator. Network initialization seeds it from the low system time. The 521-word state and cursor follow the two on-disc providers. Calling the standalone export before network initialization retains its existing behavior.

## Investigation notes

The first native lookup probe called only the module's worker setup helper. Its attach acknowledgement succeeded, but the firmware interface list was empty. Calling the full `sceNetInit` populated the list and confirmed the expected record pointer. Attaching two interfaces with the same MAC confirmed that lookup selects the earlier attachment and advances to the second after detach. The slot is listed in the [PSP library export catalog](https://pspdev.github.io/psplibdoc/modules/pspnet.prx_sceNet_lib.html).

## Verification

- The interface regression first failed on the missing lookup import. The guest tests now check pending attachment, duplicate addresses, detachment, destruction and lookup by an unaligned MAC address on the JavaScript JIT, interpreter and Wasm.
- Ridge Racer and Daxter matched 23 lifecycle observations and 1,060 random words each on all three engines. Two controlled clock seeds exercise initialization and the first refresh boundary. The oracle runs the original network provider. The fallback runs through the original Ad Hoc import stubs. The Wasm probe confirms that both original exports and both fallback import stubs execute in compiled blocks.
- The portable save test restores the attached record and resumes the shared random sequence across a refresh. The web build, 1,748 unit tests and 14 server checks passed. Five PSP autotest fixtures covering Ethernet, Ad Hoc termination, paired Matching, semaphore FIFO and an event-flag wait passed on each engine.
- The pinned PPSSPP and Jpcsp audit reports 574 pending pairs and zero missing registrations in scope.

The fallback lookup returns existing HLE interface records. Further fields populated by the original network provider and used for native interface configuration remain outside this change. The two alternate receive-context exports, device notice payloads and in-game multiplayer remain unverified.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
