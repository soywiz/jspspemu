# Handle PSP USB accessory status and guest driver registration

## Problem

EyePet Adventures stopped before its introductory screens at the unresolved `sceUsbAccGetAuthStat` import. TalkMan reported an unresolved `sceUsbbdRegister` import while initializing its microphone driver.

## Change

The accessory status syscall distinguishes an absent accessory from a connected browser media device whose PSP accessory status is unverified. A charge-only USB connection reports no accessory. The [PSP SDK accessory header](https://pspdev.github.io/pspsdk/pspusbacc_8h.html) documents both error codes.

The USB bus accepts and removes guest driver descriptors under the kernel bus library. The [PSP SDK driver record](https://pspdev.github.io/pspsdk/structUsbDriver.html) supplies the descriptor layout. Generic guest drivers run start and stop callbacks with their registered global pointer and pass callback errors back to the caller. Jpcsp models this registration and invokes the guest lifecycle callbacks. Browser-backed bus, camera and microphone drivers use their existing transport.

## Verification

- The guest syscall regressions failed on the missing imports. A separate regression failed when the guest USB microphone callback displaced the browser transport. The final tests exercise callback results, caller arguments, registration errors, driver removal and both documented accessory error states.
- The production build passed. The verification run passed 1,327 unit tests and 12 local HTTP tests with localhost binding enabled.
- EyePet Adventures passed language selection, the optional installation prompts and the developer logos in headless Chrome with the Apple WebGPU adapter and the Wasm CPU backend. It reached the animated Spanish title at 30 FPS. The synthetic camera was connected by the browser control. The title had requested zero camera frames during this pass.
- TalkMan started without the USB registration warning and reached the Spanish voice recognition prompt at 30 FPS. The opening video played and responded to START. Chrome delivered 48 kHz PCM from the synthetic microphone. The recognition prompt also restored from a save state in a fresh browser session. The game rejected the synthetic “Hola” recording in the tutorial, so speech recognition remains unverified.
- The initial diagnostic moved the worker into a subdirectory, so its relative OpenH264 URL missed the bundled decoder. That run filled the MPEG ring and showed a black screen. With the production worker URL, the decoder returned HTTP 200 and the opening video rendered. The `video/mpeg/basic` integration test passed.

Physical USB enumeration and accessory authentication are outside this emulation. Gameplay beyond the EyePet title and TalkMan microphone recognition remain unverified.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
