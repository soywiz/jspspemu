# Implement the PSP audio driver lifecycle

## Problem

The legacy audio initialization and shutdown NIDs were unresolved. PPSSPP `29f0a23` and Jpcsp `00ac4d6` report success in their user-library handlers without starting or stopping anything. The legacy and 6.60 export tables place these calls in `sceAudio_driver`. The firmware initializes the mixer at 44.1 kHz and allocates its DMA operations and event flag. Shutdown deletes the flag and tears down the audio DMA and codec. [Legacy driver catalog](https://www.javatips.net/api/jpcsp-master/psplibdoc/modules150/sceAudio_driver.java) · [Firmware 6.60 export table](https://github.com/uofw/uofw/blob/master/src/kd/audio/exports.exp) · [uOFW audio driver](https://github.com/uofw/uofw/blob/master/src/kd/audio/audio.c)

## Change

Register `sceAudioInit` and `sceAudioEnd` under both firmware generations in the driver library. Initialization starts a fresh software mixer at 44.1 kHz with the default PCM shift. Shutdown cancels pending standard PCM, SRC and analog capture waits with the kernel wait-deleted error. It releases the reservations and stops the host channels, including ordinary PCM and Vaudio channels still draining after release. Existing USB mic requests can complete during the cycle. Ordinary audio remains available from game startup and disabled between an explicit shutdown and reinitialization.

The exact PSP responses to repeated lifecycle calls, hardware allocation failures, post-shutdown calls and DMA or codec register transitions remain unverified. Older snapshots can finish their scheduled audio callbacks through the existing callback identifiers. A capture from an older snapshot without a recorded input type is treated as analog during an explicit driver reset. The four driver entries remain partial in the audit.

## Verification

- The regression failed before implementation on the missing legacy driver export. JavaScript dynarec, interpreter and Wasm now check the four driver imports, wait cancellation, destination memory preservation, USB capture during reinitialization, the default sample rate, restoration of the stopped state and single stop notifications for released channels.
- A MIPS ELF opened through the normal headless loader cycled through the legacy and 6.60 imports. Each cycle submitted synthetic PCM and reserved SRC, stopped both, rejected reservations while stopped and exited successfully on all three CPU backends.
- The production build, 1,304 unit tests and 12 serving tests passed. The loopback serving test passed when rerun with local socket access. Seven captured PSP audio fixtures passed on each backend, covering input, output, reservation, data length, routing, SRC frequency and Vaudio. The synthetic ELF and guest regression exercise the lifecycle calls directly.
- The pinned audit reports 429 pending pairs, comprising 332 unregistered pairs, three local placeholders and 94 partial implementations. The two user-library entries now record the correct driver namespace. The four verified driver imports enter the audit as partial local pairs.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
