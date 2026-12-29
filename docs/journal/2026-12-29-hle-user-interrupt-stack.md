# Run PSP user interrupt handlers on their registered stack

## Problem

The public stack registration import was missing. PPSSPP and Jpcsp list it without an implementation. The 6.60 export table also supplies kernel imports to query the stack and call a user interrupt handler with four arguments. The firmware reserves 32 bytes below the selected stack pointer and temporarily clears an optional guest word during the call. [uOFW export table](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/exports.exp) · [uOFW registration and dispatch](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [uOFW frame assembly](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/start.S) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernelInterrupt.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/InterruptManager.java)

## Change

`InterruptManager/0xEEE43F47` accepts one 8 KiB guest stack per boot. `InterruptManagerForKernel/0xCD36EB65` returns the registered top or the guest SP during a user interrupt. `InterruptManagerForKernel/0xAF799F96` calls a guest handler with the supplied stack and four arguments. Registered user subinterrupts use the stack during ordinary interrupt delivery and explicit kernel invocation. Both paths restore the interrupted SP and the optional guest word. Kernel handlers and existing titles that register subinterrupts without a stack retain their dispatch paths.

The first implementation reused the existing HLE interop executor. The JavaScript dynarec returned from the callback at the block boundary following an import, leaving the import's result in `$v0`. User interrupt calls now use the same full CPU dispatch as ordinary interrupt delivery, reaching the callback return and reporting its result.

Registration validates alignment and mapped memory before accepting the stack. The HLE uses the existing interrupt return sentinel and reports an error for an invalid explicit frame. The firmware writes a return trampoline into guest memory, changes CP0 context, and raises a fatal break for an exhausted stack. These details and physical PSP execution of the ELF remain unverified or unmodeled, so the public registration and the direct call are listed as partial in the audit.

## Verification

- The regression failed before the change on the missing kernel import. It now checks validation order, registration, active SP queries, callback arguments and result, auxiliary word restoration, automatic VBlank delivery, and the separate kernel handler path in JavaScript dynarec, interpreter, and Wasm.
- A MIPS ELF using actual PSP import tables passed through the Node headless entry point on all three backends. It exercises all three new exports, explicit subinterrupt calls, and interrupt delivery through `sceDisplayWaitVblankStart`.
- After rebasing onto the USB accessory and driver registration change, the production build passed, along with all 1,333 unit cases and 12 serving checks. Nine captured PSP fixtures passed per backend, covering subinterrupt registration, release, VBlank, GE callbacks, alarms, and virtual timers.
- The pinned audit on the rebased checkout reports 435 pending pairs, of which 323 are unregistered, 109 have partial local behavior, and three are local placeholders. This batch adds two reviewed partial exports to the pending count.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
