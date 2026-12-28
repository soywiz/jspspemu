# Dispatch registered PSP kernel debug formatters

## Problem

The pinned emulators omit a working `sceKernelRegisterKprintfHandler`. A PSP guest could print through JSPspEmu's debug output, but it could not install a guest formatter. Firmware and PSPSDK expose a handler that receives the registered work pointer, format pointer, variadic arguments and caller mode. [uOFW debug implementation](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/kdebug.c) · [PSPSDK debug utility](https://pspdev.github.io/pspsdk/group__Debug.html)

## Change

Register `KDebugForKernel/7CEB2C09` and its 6.60 alias `E201A0D8`. Both `Kprintf` and the user `sceKernelPrintf` can dispatch the guest formatter with the registering global pointer and with interrupts disabled. The callback receives the seven remaining argument registers next to the caller's stack arguments and returns a signed result through the original import. The existing emulator output remains available when no handler is registered. DIP switch set, clear and readback use the same state and control dispatch through bit 56. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_KDebugForKernel.html) · [PSP EABI stack layout](https://www.dyncall.org/docs/manual/manualse11.html)

The Syscon reset review confirmed the driver export and the request encoding. The available TA-096 controller source describes a board without WLAN, so it could not establish which WLAN reset mode asserts the line. Jpcsp logs the request without resetting the device. Syscon reset remains pending. [Syscon driver catalog](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html) · [TA-096 controller source](https://github.com/uofw/uofw/blob/master/src/syscon_firmware/firmware_ta096.c)

## Verification

- The new MIPS guest test failed at the missing registration import on JavaScript JIT and interpreter. After implementation it passed on those engines and on Wasm. It checks both registration NIDs, both print entry points, the work pointer, argument alignment and spill, interrupt state, caller GP, return values, invalid user pointers and callback replacement, removal and DIP gating.
- The browser build, 1,136 unit tests and 12 web server checks passed. The captured PSP cases `modules/loadexec/loader` and `intr/mfic` passed in JavaScript JIT, interpreter and Wasm. The registered-formatter regression uses guest MIPS instructions in the emulator. No physical PSP capture for the formatter is available.
- The pinned inventory fell from 407 to 406 entries, comprising 372 missing pairs, 10 local placeholders and 24 partial local implementations. The additional firmware NIDs and DIP operations are outside the positive implementation set in the two pinned references.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
