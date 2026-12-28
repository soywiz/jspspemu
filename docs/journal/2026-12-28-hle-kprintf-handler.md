# Dispatch registered PSP kernel debug formatters

## Problem

The pinned emulators omit a working `sceKernelRegisterKprintfHandler`. A PSP guest could print through JSPspEmu's debug output, but it could not install a guest formatter. Firmware and PSPSDK expose a handler that receives the registered work pointer, format pointer, variadic arguments and caller mode. [uOFW debug implementation](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/kdebug.c) · [PSPSDK debug utility](https://pspdev.github.io/pspsdk/group__Debug.html)

## Change

Register `KDebugForKernel/7CEB2C09` and its 6.60 alias `E201A0D8`. Both `Kprintf` and the user `sceKernelPrintf` can dispatch the guest formatter with the registering global pointer and with interrupts disabled. The callback receives the seven remaining argument registers next to the caller's stack arguments and returns a signed result through the original import. The existing emulator output remains available when no handler is registered. DIP switch set, clear and readback use the same state and control dispatch through bit 56. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/sysmem.prx_KDebugForKernel.html) · [PSP EABI stack layout](https://www.dyncall.org/docs/manual/manualse11.html)

The Syscon reset review confirmed the driver export and the request encoding. Jpcsp's high-level handler logs the request. Its MMIO handler processes the encoded command `0x84` by clearing WLAN packet buffers and restarting controller boot. It leaves the controller alone for `0x04`. The available TA-096 controller source describes a board without WLAN, so the radio's behavior between assertion and release remains unverified. Syscon reset remains pending. [Syscon driver catalog](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html) · [Pinned Jpcsp Syscon MMIO](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/memory/mmio/syscon/MMIOHandlerSyscon.java) · [TA-096 controller source](https://github.com/uofw/uofw/blob/master/src/syscon_firmware/firmware_ta096.c)

## Verification

- The new MIPS guest test failed at the missing registration import on JavaScript JIT and interpreter. After implementation it passed on those engines and on Wasm. It checks both registration NIDs, both print entry points, the work pointer, argument alignment and spill, interrupt state, caller GP, return values, invalid user pointers and callback replacement, removal and DIP gating.
- The browser build, 1,136 unit tests and 12 web server checks passed. The captured PSP cases `modules/loadexec/loader` and `intr/mfic` passed in JavaScript JIT, interpreter and Wasm. The registered-formatter regression uses guest MIPS instructions in the emulator. No physical PSP capture for the formatter is available.
- The six full JIT integration shards passed 809 of 810 cases with Deno 2.9.9 and macOS WebGPU. The results were 243/243, 113/114, 114/114, 113/113, 113/113 and 113/113. `threads/scheduling/callcosts` measured 50–90% of a mono ATRAC decode interval for the lower-priority thread, against more than 90% in the capture. The first isolated retry also failed. In three subsequent alternating runs per revision, the parent `afebfe89` passed once and the implementation passed twice. Every failure showed the same ATRAC scheduling variance.
- The pinned inventory fell from 407 to 406 entries, comprising 372 missing pairs, 10 local placeholders and 24 partial local implementations. The additional firmware NIDs and DIP operations are outside the positive implementation set in the two pinned references.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
