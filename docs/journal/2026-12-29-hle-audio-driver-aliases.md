# Link the firmware audio driver aliases

## Problem

The legacy and 6.60 audio driver libraries expose the standard PCM, SRC and analog input operations. JSPspEmu already runs those operations through `sceAudio`, while the corresponding `sceAudio_driver` imports were unresolved. The firmware uses matching NIDs in both libraries for older exports and distinct driver NIDs in 6.60. [Firmware library catalog](https://pspdev.github.io/psplibdoc/modules/audio.prx_sceAudio_driver.html) · [Firmware 6.60 export table](https://github.com/uofw/uofw/blob/master/src/kd/audio/exports.exp) · [NID translation table](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c)

## Change

Register 23 legacy and 24 firmware 6.60 driver aliases for the existing audio operations. Identical NIDs reuse their original export. Remapped NIDs declare their own identifier and firmware version while using the original ABI wrapper and audio state. The 6.60 driver introduces the verified `sceAudioOutput2GetRestSample` NID as well. The original lifecycle and volume controls remain driver exports. The driver accepts only the confirmed aliases, and the 6.60 driver NIDs stay in that library.

The aliases inherit the software mixer timing and analog input limitations of the existing `sceAudio` functions. Loopback and the undocumented driver controls require separate behavior.

## Verification

- The regression failed before implementation on the missing firmware 6.60 frequency NID. It now passes on JavaScript dynarec, interpreter and Wasm, covering shared channel reservation, signed PCM, sample rate, mono routing, SRC and analog capture. An independent check compared all 47 registered pairs and their bound functions with the two firmware tables.
- A MIPS ELF opened in the normal headless loader mixed driver and user imports. On each backend it submitted synthetic PCM at 48 kHz, submitted SRC at 22.05 kHz, drained the channels and exited. Portable snapshots recorded before and after the change restored on each backend, then released and reserved the same channel through the new driver imports.
- The production build, 1,308 unit tests and 12 serving tests passed on the updated main base. The sandboxed server run could not bind loopback. The run with local socket access passed. Seven captured PSP audio fixtures passed on each backend, covering shared input, output, reservation, data length, routing, SRC frequency and Vaudio. The synthetic ELF and syscall regressions cover the aliases directly.
- The pinned PPSSPP and Jpcsp audit remains at 429 pending pairs. The firmware alias check was generated independently of the pinned references.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
