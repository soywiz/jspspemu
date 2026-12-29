# Implement the panned audio driver timing control

## Problem

The 6.60 `sceAudio_driver` export `0xFF298CE7` was unresolved. The firmware sets a two-channel range when its argument is nonzero. After `sceAudioOutputPannedBlocking` attempts to submit a buffer, channels 5 and 6 in that range call `sceKernelDelayThread(3000)` and then return the audio result. The driver initializes with this range disabled. [Firmware export table](https://github.com/uofw/uofw/blob/master/src/kd/audio/exports.exp) · [uOFW audio driver](https://github.com/uofw/uofw/blob/master/src/kd/audio/audio.c)

## Change

Expose the driver toggle and apply its delay on the guest clock. A busy channel still waits for the mixer to accept its buffer before starting the extra delay. An explicit release during the delay preserves the already determined PCM result. The toggle resets on audio initialization and is preserved in save states. The delay uses the existing scheduler allowance of 10 microseconds and is skipped when the caller cannot wait.

## Verification

- The guest regression failed on the missing driver import before the change. It now covers the zero and nonzero settings, channels 4 through 7, ordinary and panned output variants, volume validation, wait release and the two-stage mixer wait on JavaScript dynarec, interpreter and Wasm. A save taken during the second wait resumes with the same result.
- A MIPS ELF opened in the normal headless loader measured elapsed guest time through `sceKernelGetSystemTimeLow`. All three backends observed at least 3,000 microseconds only on the two paced channels while the setting was enabled. The PSP hardware timing for this private control remains unmeasured.
- The production build, 1,311 unit tests and 12 serving tests passed. Eight captured PSP tests for audio output and thread wait release passed on each backend. The captured cases exercise the existing paths with default timing. The synthetic ELF and guest regression exercise the toggle directly.
- The pinned PPSSPP and Jpcsp audit remains at 429 pending pairs. The new NID was verified against the firmware source outside those inventories.

## Investigation notes

- The neighboring `0x5182B550` reads and writes deferred codec configuration whose argument is unused by the recovered codec implementation. The observable hardware effect remains unresolved. The loopback operation changes the audio controller registers and codec state. Its signal path remains unresolved.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
