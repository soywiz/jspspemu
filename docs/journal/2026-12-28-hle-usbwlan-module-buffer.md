# Load plain PSP modules through the USB/WLAN buffer API

## Changes

- Implemented `ModuleMgrForUser` NID `F9275D98` with the size-first argument order. It loads a plain PSP executable from a validated guest buffer using the existing placement, relocation, and import linker.
- The caller checks follow the Memory Stick and USB/WLAN levels in the firmware source. The user-buffer path rejects kernel-marked module headers and kernel load segments. Interrupt calls and malformed input report kernel errors. Encrypted containers are outside this buffer path. [Firmware loader](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/loadModule.c)

## Verification

- Both guest tests initially failed at the missing import. They now verify load, registration, and unload of the pinned `startoptions/child.prx` under an eligible caller. They check a regular user caller, interrupt context, empty and invalid buffers, and a kernel-marked image. The source buffer is preserved.
- The build, 926 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions`, `modules/queryinfo/queryinfo`, `modules/nostart/nostart`, and `modules/loadexec/loader` passed on the JIT and interpreter. Those captures exercise neighboring loader paths. A direct hardware capture for the USB/WLAN import was unavailable.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
