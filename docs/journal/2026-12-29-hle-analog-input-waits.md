# Track PSP analog input buffers and waits separately from USB

## Problem and change

The analog length and poll imports reported the shared microphone capture state even when the last request belonged to USB. An explicit analog wait could also run alongside a second explicit wait or a blocking capture. The PSP 6.60 audio driver uses a single wait slot and records the original sample count for the active or last analog destination. A null destination clears that count and stops writing PCM while the in-flight DMA blocks finish. [Firmware audio driver](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/audio/audio.c#L1540) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceAudio.cpp#L611) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceAudio.java#L854)

The analog poll, length, explicit wait and blocking capture now follow the same buffer state. Clearing the destination leaves already-published samples intact and consumes the remaining host PCM as the scheduled transfer ends. A waiting thread wakes when that transfer ends. USB poll, wait and length observe USB captures. The two paths still share the emulated capture device. Older snapshots that carry only a single sample count can restore the capture it describes.

## Verification

- The guest regressions first failed because the uninitialized imports returned zero. They now pass on JavaScript dynarec, interpreter and Wasm and cover the single wait slot, clearing the destination while a thread waits, discarded PCM, analog and USB interleaving, release, save-state restore, and the legacy and 6.60 driver aliases.
- A MIPS ELF ran through the normal headless loader on all three engines. It verified uninitialized and idle poll results, completion of an asynchronous analog capture, the separate USB count, and clearing the analog destination. The initial headless build invocation had no executable argument. The subsequent runs supplied the linked ELF and reached its success message on each backend.
- The European TalkMan disc restored its Basic Conversation state through the normal Chromium player on Apple WebGPU with Wasm. The game started five analog captures and polled length 146 times. The 48 kHz synthetic microphone source delivered 35,200 guest samples at 11,025 Hz, with a peak of 14,038. No browser errors or dialogs appeared. Physical microphone capture and phrase recognition remain unverified.
- The production build passed. The focused run passed 38 checks, the full unit suite passed 1,507 checks, and the local server suite passed 14. Six captured PSP audio fixtures passed on each backend, covering input and output, sample lengths, reservations, routing, and blocking Vaudio.
- The pinned audit reports 531 pending pairs across 102 libraries. The newly reviewed explicit analog wait remains partial because exact physical wake timing and interruption behavior are unverified. The driver NIDs are aliases, and the poll and length operations have verified local behavior.

## Execution metadata

- Date — 2026-12-29 UTC
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
