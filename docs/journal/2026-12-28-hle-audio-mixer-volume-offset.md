# Apply the PSP driver volume offset to ordinary PCM

## Problem

PPSSPP `29f0a23` and Jpcsp `00ac4d6` list `0x927AC32B` in the user library and leave its argument unapplied. The legacy driver NID and `0xF86DFDD6` in firmware 6.60 resolve to the same operation. The firmware adds eight to the signed argument and uses the resulting shift when converting the accumulated PCM to 16-bit samples. [Legacy driver import](https://lukasz.dk/mirror/forums.ps2dev.org/viewtopic4c73.html?t=8462) · [Firmware 6.60 NID mapping](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c) · [uOFW audio mixer](https://github.com/uofw/uofw/blob/master/src/kd/audio/audio.c)

## Change

Register both NIDs in `sceAudio_driver`. The imports share the standard PCM mixer's shift and affect subsequent submissions. When the shift differs from eight, apply the firmware's fixed-point channel volume, arithmetic shift and signed saturation to a stereo copy of the input. The default shift uses the existing submission path. The shift is part of the audio module state, with a default of eight for older states.

The host receives separate playback channels, so the shift and saturation occur per submission. Firmware accumulates overlapping PSP channels before saturation. The host already has each accepted buffer by the time the guest can change the shift. The firmware also adjusts the analog codec separately. These differences leave both imports at partial coverage. [uOFW codec volume controls](https://github.com/uofw/uofw/blob/master/src/kd/codec/codec.c)

## Verification

- The guest-stub regression failed at the missing legacy driver export on the preceding revision. It now passes on JavaScript dynarec, interpreter and Wasm. It checks both NIDs, signed stereo rounding, saturation, mono expansion, restoration of the previous shift after loading a save and the separate SRC stream.
- A MIPS ELF opened through the normal headless loader reserved a channel, called both driver imports, submitted synthetic signed PCM and exited. On all three backends the host received sample pairs `(12500, -15000)`, `(32767, -32768)` and `(25000, -30000)` for offsets `1`, `-1` and `0`.
- The production build, 1,231 unit tests and 12 serving tests passed. Seven captured PSP audio tests passed on each backend, covering input, output, reservation, data length, routing, SRC frequency and Vaudio. The synthetic ELF covers the specific driver call. The captured tests exercise the shared audio paths.
- The pinned audit reports 425 pending pairs, comprising 332 unregistered pairs, three local placeholders and 90 partial implementations. Two verified driver NIDs enter the audit as partial local pairs. The user-library pair remains listed with the corrected firmware-library classification.

## Investigation notes

- The USB microphone references name a gain argument and return success without applying it. The published USB audio convention does not establish how the PSP driver encodes this argument. Both microphone initialization imports remain unresolved.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
