# Query registered PSP interrupt handlers

## Problem

The public interrupt query was missing. PPSSPP returns success without a record and Jpcsp marks the export unimplemented. In the 6.60 firmware, the public import returns `0x80020001`. The separate kernel export reads a 56-byte record and reports a handler. The 6.60 loader also exports `sceKernelMaskLibraryEntries` as a zero-argument no-op. [uOFW interrupt manager](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [uOFW loader](https://github.com/uofw/uofw/blob/master/src/kd/loadcore/loadcore.c) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelInterrupt.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/InterruptManager.java)

## Change

The `InterruptManager/0xD2E8363F` import returns the firmware error and leaves guest memory alone. `InterruptManagerForKernel/0x68B5CA51` writes the handler address, argument, module GP, interrupt number, subinterrupt count, level and enable state for guest registrations. Registration captures the GP of the handler's owning module when available. Invoking a registered subinterrupt uses that GP. The record leaves word 28 untouched and uses cleared logging values for timing fields.

`LoadCoreForKernel/0x1915737F` resolves to the documented no-op. Firmware-owned interrupt descriptors, hardware masks for synthetic devices and timing counters remain unmodeled. Older snapshots can still use the stored CPU state for the GP when no registration GP was saved.

## Verification

- The regression originally failed on the missing public import. On JavaScript dynarec, interpreter, and Wasm it now checks the public error, the untouched output, the loader no-op, both handler types, the GP used by a callback, disabled and enabled states, invalid parameters, and cleared entries after release.
- A guest ELF loaded through the Node headless entry point passed on all three backends. It uses real imports, verifies that the GP comes from its module descriptor after the caller changes its register, and executes the registered subinterrupt before reading its output.
- The production build, 1,328 unit cases, and 12 serving checks passed. Six captured PSP fixtures passed per backend, covering GE callbacks, the loader, alarms, and virtual timer interrupts. The ELF calls all three new exports directly.
- The pinned audit reports 431 pending pairs, of which 324 are unregistered, 104 have partial local behavior, and three are local placeholders. The public rejection and firmware no-op resolve. The kernel query enters the pending list for its unmodeled fields.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
