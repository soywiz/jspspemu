# Complete the offline PSN and Store Checkout dialog flows

## Problem

Taiko no Tatsujin Portable DX (`NPJH50426`) opens two distinct PSP dialogs for its network and store flows. Its PSN wrapper supplies an 84-byte parameter block. Its Store Checkout wrapper supplies an 80-byte block, also used by Split/Second. Both poll the utility status and close the dialog before consuming the outcome. The missing imports previously raised an emulator message and prevented these wrappers from finishing their normal dialog lifecycle. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility.html)

## Change

The eight imports now validate their parameter blocks, acquire the active utility slot and progress through the phases used by the game. The existing system presenter displays the service's unavailable state. Acknowledging the message returns `NP_AUTH_SERVICE_DOWN` through the common result word. Cancel returns the common cancellation result. Headless execution returns the service error when the guest updates. Closing the dialog releases its slot and preserves the result. [PSP NP authentication errors](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1314)

## Verification

- The guest regression failed on the missing PSP exports before the change. It passed on JavaScript JIT, the interpreter and Wasm afterward. It exercises wrong-mode and duplicate calls, status transitions, cancellation, declined host prompts, headless completion and untouched guest fields.
- The original Taiko startup and update routines ran on all three engines. The PSN path used `0x08972400` and `0x0897253C` and returned the failure result. The Store Checkout path used `0x08972924` and `0x08972890` and returned the cancellation result. Both original polling loops reached their terminal state. The Store Checkout block size was independently confirmed in the American Split/Second executable.
- Playwright ran the same Spanish-language PSP probe against both browser builds. The earlier build displayed the unresolved import message. The current build displayed the service error, dismissed the message on acknowledgment and canceled the Store Checkout prompt with Escape. Chrome had a WebGPU adapter and ran the bundled Sprite Sample afterward.
- The production build, 1,578 unit tests and 14 web server tests passed. Captures for `utility/msgdialog/dialog`, `utility/msgdialog/abort`, `utility/systemparam/systemparam` and `net/npauth/ticketparam` passed on all three engines.
- The pending inventory contains 550 pairs and zero unregistered entries. The eight dialog imports remain partial. Live sign-in, commerce, entitlement handling and the exact dialog timing on a physical PSP are unverified.

![Previous build showing the missing PSP import in the test program](images/2026-12-30-hle-psn-checkout-dialogs/before.png)

![Current build showing the PlayStation Network service error in the same test program](images/2026-12-30-hle-psn-checkout-dialogs/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
