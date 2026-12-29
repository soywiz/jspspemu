# Emit PlayStation Portable SIRCS infrared frames

## Problem

The `sceSircsSend` import at `0x71EEF62D` was unresolved. PPSSPP passes the guest command to Android's infrared emitter. Its Android helper uses a 52 ms period and caps the request at four frames. A physical PSP scope trace reports a 45 ms repeat period. [Pinned PPSSPP helper](https://github.com/hrydgard/ppsspp/blob/29f0a23/android/src/org/ppsspp/ppsspp/InfraredHelper.java) · [PSP hardware trace](https://lukasz.dk/mirror/forums.ps2dev.org/viewtopicc909.html?start=60&t=1594)

## Change

The user and driver libraries now convert the four-byte PSP SDK packet to a 40 kHz SIRCS envelope. The encoder writes the seven command bits before the device bits, least-significant bit first, for each of the 12-, 15-, and 20-bit formats. The final off interval pads the frame to 45 ms. The host can observe the envelope through `Emulator.onInfraredTransmission`, which publishes one frame and the requested repeat count. This keeps the host event size independent of that count. The signal belongs to the host and stays outside guest snapshots. [SDK packet](https://pspdev.github.io/pspsdk/pspsircs_8h_source.html) · [Driver export catalog](https://pspdev.github.io/psplibdoc/modules/sircs.prx_sceSircs_driver.html)

The user NID remains partial. The transmission envelope follows the hardware trace, while physical emitter integration, guest call duration, exact firmware error codes and the receive path still need verification. The audit reports 468 pending pairs across 100 libraries, with 309 explicitly unimplemented, 159 partial and zero unregistered candidates.

## Verification

- The new guest tests first failed with the unresolved-import result on dynarec, interpreter, and Wasm. They now cover both firmware libraries, all three bit widths, timing and order of the bursts, the requested repeat count, the unchanged guest packet and rejection of invalid input.
- A synthetic MIPS ELF opened through the normal headless loader imports both libraries. Its host observer decodes the emitted envelopes, including the 12-bit word used in the original PSP scope test, on each backend.
- The production build, 1,404 unit tests and 12 serving checks passed. The captured PSP cases `ctrl/ctrl`, `ctrl/sampling/sampling` and `power/cpu` passed on all three engines. Those captures exercise controls and power. The guest regression and ELF exercise SIRCS directly.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
