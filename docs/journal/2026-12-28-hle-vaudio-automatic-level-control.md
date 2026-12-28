# Apply Vaudio automatic level control to guest PCM

## Problem

The user and driver libraries lacked the `sceVaudioSetAlcMode` import. The pinned PPSSPP handler validates the mode and leaves playback unchanged. Jpcsp marks the function unimplemented.

## Change

Add the shared Vaudio import for modes 0 and 1. Mode 1 processes accepted stereo PCM blocks whose frame count is a multiple of eight. Apply one gain envelope to both channels and limit the peak before sending samples to the existing SRC output queue. The guest buffer and ordinary SRC output calls retain their original samples. The gain follows its reservation and survives a save state. [PSPSDK API](https://pspdev.github.io/pspsdk/pspvaudio_8h.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceVaudio.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceVaudio.java)

The local normalizer targets an RMS of 4,096 in signed 16-bit PCM, caps boost at four times the original signal, and uses 8 ms for attenuation and 120 ms for gain recovery. The import remains partial because these settings and the exact Media Engine output are unverified on hardware. The separate Vaudio effect presets and Media Engine parameter remain open.

## Verification

- The guest regression fails on the missing NID in the baseline. It covers both aliases, invalid modes, PCM level changes and peak bounds, unchanged guest memory, ordinary SRC output, odd frame counts and fresh reservations.
- A MIPS ELF reserves and plays synthetic quiet and loud PCM through the normal headless loader. Captured PCM changes with ALC enabled and matches exactly before enabling and after disabling. The ELF passes on the dynarec, interpreter and Wasm.
- Six hardware captures passed on each backend, covering Vaudio blocking, queue depth, Output2 frequency and release, remaining samples and ordinary output. These captures exercise the shared audio paths.
- A portable state probe resumed the active Vaudio reservation on all three backends and reproduced the next block's gain envelope sample for sample.
- The production build, 1,208 unit checks and 12 serving checks passed. The pinned audit reports 417 pending pairs, comprising 346 unregistered imports, three placeholders and 68 partial implementations.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
