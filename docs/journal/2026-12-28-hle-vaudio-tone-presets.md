# Apply PSP Vaudio tone presets to stereo PCM

## Problem

The user and driver libraries were missing the Vaudio effect selector at NID `0x346FBE94`. Sony describes Heavy, Pops, Jazz and Unique as distinct tone profiles. PPSSPP records that the firmware wrapper accepts values zero through four, discards the public volume argument and uses the Media Engine for eligible blocks. [PSP-1000 instruction manual, page 33](https://www.playstation.com/content/dam/global_pdc/en/corporate/support/manuals/psp-docs/JA_PSP-1000_WEB.pdf#page=33) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceVaudio.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceVaudio.java)

## Change

Register the shared export in both firmware libraries. Apply the selected profile to queued Vaudio stereo blocks with a frame count divisible by eight. Two first-order low-pass stages derive bass, middle and treble bands, with independent history for each stereo channel. Keep filter history across accepted writes and save-state restore. Clear it when selecting Off or releasing the channel. The combined effect and automatic level control path keeps a floating-point intermediate so the limiter can operate before conversion to signed 16-bit PCM.

The band frequencies and gains approximate the manual's descriptions. The PSP Media Engine's measured transfer curves, fixed-point behavior and timing remain unverified. The separate Media Engine reservation and parameter exports still need a verified guest contract.

## Verification

- The three new regressions fail on the preceding implementation with a missing export and pass on JavaScript dynarec, interpreter and Wasm. They cover band response, alias state, invalid modes, clipping, channel isolation, guest buffer contents, SRC playback, ineligible frame counts and save-state continuation.
- A synthetic MIPS ELF called both firmware libraries through the normal headless loader and exited through the guest exit syscall on all three CPU backends. The loader PCM observer captured 30 blocks and measured the same RMS gains on all three backends, relative to Off.

| Preset | 70 Hz | 900 Hz | 11 kHz |
| --- | ---: | ---: | ---: |
| Heavy | 1.749 | 1.110 | 1.603 |
| Pops | 1.058 | 1.518 | 1.155 |
| Jazz | 1.372 | 1.061 | 1.374 |
| Unique | 1.484 | 1.309 | 1.430 |

- Six captured PSP autotests passed on each backend. They exercise blocking Vaudio, buffering depth, Output2 frequency, release and rest length, and sceAudio output. The captures exercise the shared audio paths. Preset response was measured with the synthetic ELF on the emulator.
- The production build, 1,221 unit tests and 12 serving tests passed.
- The pinned audit reports 418 pending pairs, comprising 335 unregistered imports, three local placeholders and 80 partial implementations. Both Vaudio library entries remain pending as partial local behavior.

## Investigation notes

- The expanded ELF exceeded the original code space before the import stubs. Moving its entry point to a dedicated region after the three PCM buffers let all imports resolve and the guest exit normally.
- The PSPSDK describes an effect-volume return value. The pinned firmware notes describe a zero return and a discarded volume argument. The emulator follows the latter observation pending a hardware probe. [PSPSDK Vaudio header](https://pspdev.github.io/pspsdk/pspvaudio_8h.html) · [PPSSPP firmware notes](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceVaudio.cpp)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
