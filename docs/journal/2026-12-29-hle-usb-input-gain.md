# Apply the USB microphone input gain

## Problem

The basic USB microphone initializer at `0xB8E536EB` was unresolved. Both pinned emulators identify the second argument as input gain but leave it unapplied. The TalkMan board documentation identifies the WM8950 ADC and its data sheet describes the programmable gain range. [PPSSPP USB microphone](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsbMic.cpp) · [Jpcsp USB microphone](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUsbMic.java) · [TalkMan board](https://uofw.github.io/upspd/docs/hardware/psp_doc.pdf#page=35) · [WM8950 data sheet](https://www.farnell.com/datasheets/68540.pdf#page=14)

## Change

The user and driver libraries store a shared USB input gain. The capture engine applies it to blocking and asynchronous microphone samples before converting them to signed 16-bit guest PCM. A capture keeps the gain selected when it started. The analog and camera input settings are independent, and older snapshots retain the default unity gain.

The USB model interprets the signed gain as decibels in 0.75 dB steps, bounded to the WM8950 range of −12 to +35.25 dB. The physical PSP argument units, saturation rules, and the other two arguments need verification. The extended initializer `0x45310F07` remains unresolved because the references give a six-word block with unknown fields. The audit reports 464 pending pairs, 302 explicitly unimplemented, 162 partial and zero unregistered candidates. [Driver export catalog](https://pspdev.github.io/psplibdoc/modules/usbmic.prx_sceUsbMic_driver.html) · [Jpcsp extended structure](https://www.javatips.net/api/jpcsp-master/src/jpcsp/HLE/kernel/types/pspUsbMicInputInitExParam.java)

## Verification

- The new guest regression first failed on the missing driver initializer on dynarec, interpreter, and Wasm. It now verifies signed gain, clipping, untouched buffer boundaries, the gain of a capture already in progress, state restoration, and independent analog PCM.
- A synthetic MIPS ELF opened in the normal headless loader imports both firmware libraries and checks the signed guest PCM under boost, attenuation and clipping on each backend.
- The production build, 1,411 unit tests, and 12 serving checks passed. The captured PSP cases `audio/sceaudio/input`, `audio/sceaudio/output`, `audio/sceaudio/datalen`, `audio/sceaudio/routing`, and `audio/sceaudio/reserve` passed on all three engines. Those captures exercise the shared audio paths. The guest regression and ELF exercise USB gain directly.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
