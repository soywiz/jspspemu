# Dispatch PSP device control to registered guest drivers

## Change

`sceIoDevctl` and `sceIoSync` now route to the device-control slot of a registered guest driver. The callback receives the unit, device path, command, and buffer arguments. `sceIoSync` supplies the firmware's four-byte flag in a temporary buffer. The operation retains the driver and its scratch allocation until the callback returns. Built-in devices continue through the existing VFS device dispatch. [uOFW device control dispatch](https://github.com/uofw/uofw/blob/master/src/kd/iofilemgr/iofilemgr.c) · [uOFW driver ABI](https://github.com/uofw/uofw/blob/master/include/iofilemgr_kernel.h)

## Verification

- The new fixture registered a driver with a PSP callback and initially got a missing-device error. Both engines now return the callback's result and pass its expected command, flag, and buffer lengths. They also reject a missing input buffer, return the unsupported-operation error for an empty callback slot, and allow the driver to be removed after the calls.
- The build passed. Unit and server results were 1037/1037 and 12/12. The PSP captures `io/async/async`, `io/fatmsdevctl/fatmsdevctl`, `io/iodrv/iodrv`, and `io/io/io` passed in the JavaScript JIT and interpreter. The driver fixture verifies the new operation itself.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
