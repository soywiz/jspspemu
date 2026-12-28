# Boot the PSP Media Engine through its driver imports

## Problem

Eight firmware NIDs for `sceMeBootStart` had no handler. A guest could pulse the Media Engine reset register, but it could not boot through the driver or select the mode used by the PSP shell to initialize AAC with the flags at 0x2c and 0x2d.

## Change

Validate modes 1 through 4 and apply the PSP-2000 mapping of modes 1, 3 and 4 to mode 3. Use the existing reset path to stop the secondary CPU, install the built-in bootstrap and restart it. The secondary CPU writes the ready word, and the AAC decoder initialization checks the selected mode. PPSSPP models the mode and its AAC gate. Jpcsp lists the alias NIDs and leaves their handlers inert. [PPSSPP mode and AAC handling](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceAudiocodec.cpp) · [Jpcsp alias table](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMeBoot.java)

A snapshot taken during boot initially failed on the Media Engine CPU configuration. Binding that object exposed a second missing live reference for its instruction cache. The secondary CPU now starts from a launch-owned reset template, with its config and cache bound in portable snapshots. The resumed CPU finishes the pending boot using the saved timer and registers.

## Verification

- The new guest regression fails on the missing 6.60 NID in the baseline. It covers all eight aliases, invalid modes, restart after a guest-installed program, the ready mailbox, and mode-dependent AAC initialization and PCM output. It passes for PSP-1000 and PSP-2000 memory configurations with the dynarec, interpreter and Wasm.
- A MIPS ELF importing the driver and AAC functions boots through the normal headless loader, observes the ready mailbox and decodes a synthetic silent AAC frame on all three backends. Hardware captures for the AAC context, ATRAC3 errors, ME audio FIFO and ME VRAM each pass on those backends.
- The portable state regression restores a boot in progress. A separate probe restored the same state on all three backends. A state encoded by the previous Media Engine loaded in the new runtime and could then reboot in mode 3.
- The production build, 1,195 unit checks and 12 serving checks passed. The pinned audit reports 414 pending pairs, comprising 348 unregistered imports, seven placeholders and 59 partial implementations.

The eight aliases use the built-in boot program. Firmware image selection, physical boot timing, and the effects of individual flags on PCM on a physical PSP remain unverified.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
