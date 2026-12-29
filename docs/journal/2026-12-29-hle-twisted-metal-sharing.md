# Verify the Twisted Metal: Head-On Game Sharing transfer

## Transfer verification

The European game sends a 0x54-byte request from Multiplayer › Host Game Sharing. Its callback uses the number 4 as its opaque argument. The initial local probe mistook that value for a guest pointer and threw before the HLE could run. Guarding the probe read let the existing handler run with the original argument.

Two Chromium players on Wasm discovered the offer without a code through a local relay. The sender approved the request and both players displayed byte-based transfer progress. The callback terminated on call 182 after returning 6,065,584 bytes. The assembled PBP's SHA-256 matched `PSP_GAME/USRDIR/UPLOAD.DAT` on the source disc. The receiver loaded and executed the delivered PBP through the ordinary player.

## Receiver startup

The receiver remained black. Running the exact same PBP through the shared headless entry point reproduced the startup sequence on JavaScript dynarec, interpreter, and Wasm. The game saw a reported UMD, requested `disc0:/PSP_GAME/USRDIR/`, received the missing-device error, and called `sceKernelExitGame`. A local diagnostic with an empty UMD drive stopped the main thread at the drive wait. Starting the same buffer with the firmware USB/WLAN launch type and an empty argument block still reached the same directory failure. These results leave the title's shared startup requirements unresolved. [PSPSDK boot type](https://pspdev.github.io/pspsdk/pspinit_8h.html) · [Firmware buffer launch](https://github.com/uofw/uofw/blob/master/src/kd/loadexec/loadexec.c#L809)

The current production build passed. All 1,482 unit and 14 local server tests passed. The pinned references still give 528 pending pairs across 102 libraries. The audit records the verified transfer and the receiver failure. The 0x50-byte request and a playable Twisted Metal demo remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
