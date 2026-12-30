# Apply extended USB microphone input gain

## Problem

TalkMan imports `sceUsbMicInputInitEx` at NID `0x45310F07`. The pinned PPSSPP `29f0a23` and Jpcsp `00ac4d6` references leave the configuration inert. Jpcsp identifies a six-word parameter block. The local user export was an unresolved placeholder. [PPSSPP USB microphone](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsbMic.cpp) · [Jpcsp USB microphone](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUsbMic.java)

## Firmware evidence

TalkMan's normal boot loads `sceUSBMic_Driver`. Its user and driver libraries resolve the extended initializer to the same entry point. The original code reads the low halfword from each of six slots in a 24-byte buffer. The basic initializer sends the same internal routine its first three arguments as halfwords, followed by `0`, `3`, and `2`. The second halfword is the gain argument. The later device command copies the packed configuration into a USB request. The driver does not interpret the other settings or convert the gain units.

Direct calls to the original driver returned `0x80243821` before start and `0x80243804` for null and kernel pointers from a user call. A reference harness set the driver's started flag to isolate input handling on the disconnected bus. A mixed-word input with gain `0x04ABFFFA` stored `0xFFFA`, and the basic call with gain `-6` stored the same value. These observations matched on JavaScript, the interpreter, and Wasm. [PSP USB error constants](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#790-795) · [PSP USB microphone exports](https://pspdev.github.io/psplibdoc/modules/usbmic.prx_sceUsbMic.html)

## Change

The extended initializer checks the started USB microphone driver and validates the parameter range before applying the signed gain. The two exports and their driver alias use the existing gain model and capture pipeline. The basic initializer now retains only the signed low halfword of its gain argument, as the original driver does. Captures already in progress keep their starting gain. The modeled gain units and the other accessory controls remain unverified. The audit keeps the initializer partial.

## Verification

- The guest syscall regression returned the unresolved import error before the change. All 26 focused audio tests passed afterward. They cover driver start and stop, null and inaccessible buffers, signed halfword decoding, blocking and asynchronous capture, and state restoration on the three CPU backends.
- Booted the local European TalkMan image on the three backends, then invoked its own USB start, extended initializer, and capture import stubs from a test guest thread. In each run, the selected gain converted synthetic `+0.25` and `-0.25` samples to `+4106` and `-4106` signed PCM in guest memory. The harness directly selected those imports. Whether TalkMan invokes the extended initializer during normal play and how the accessory affects speech recognition remain open.
- The production build, all 1,586 unit tests, and all 14 local server tests passed. The five `audio/sceaudio` PSP autotests passed on each of the JavaScript JIT, interpreter, and Wasm backends.
- The pinned audit reports 548 pending pairs, with 257 explicit placeholders, 291 partial implementations, and no unregistered candidates.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
