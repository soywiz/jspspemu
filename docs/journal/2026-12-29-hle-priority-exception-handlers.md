# Dispatch PSP breakpoints through priority exception handlers

## Problem

JSPspEmu could dispatch `BREAK` to a registered default handler. Games and kernel modules that imported ordinary or priority registration could not put a handler on a specific exception chain. The firmware exports both versions of those imports and keeps each cause in a separate priority-sorted list. [PSP SDK exception API](https://pspdev.github.io/pspsdk/pspexception_8h.html) · [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/exceptionman.prx_ExceptionManagerForKernel.html) · [uOFW exception manager](https://github.com/uofw/uofw/blob/master/src/kd/exceptionman/exceptions.c) · [Firmware NID mapping](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c)

## Change

Register the SDK and 6.60 NIDs for ordinary, priority, and release operations and the two earlier aliases for reading and releasing the default handler. Ordinary registration uses priority two. Priority registration masks the priority to two bits, inserts the lower number first, and puts a new entry before entries of equal priority. The link words contain the next handler entry address and each chain's tail points to the current default. Removing a record clears its link word. Registrations through different NIDs or RAM aliases cannot link the same record twice.

The breakpoint dispatcher selects the cause-nine chain before the default and uses the existing EPC, Cause, EXL, and saved-register handling. The guest controls whether to follow a link or return with `ERET`. The priority table is saved alongside the thread manager and old states can omit it. Guest registrations are bounded by the firmware's 32-entry table size. Firmware-owned records, other CPU exception sources, and the precise pool exhaustion result on a physical PSP remain open, so the new registration and release implementations are reviewed as partial.

## Verification

- The regression failed before the change on the missing SDK registration import. It now verifies multiple causes, priority order and ties, kernel permission, alias duplicates, release from the head and middle, a rebuilt default link, and a guest return through `ERET`. The six focused cases pass across JavaScript dynarec, interpreter, and Wasm.
- A MIPS ELF using actual import tables passed in Node headless mode on all three backends. A separate portable state probe saved execution during a `BREAK`, ran the restored chain, removed the specific handler, and verified default delivery in each backend.
- The production build passed. All 1,342 unit cases and 12 serving checks passed. Seven captured PSP fixtures passed per backend, covering `ERET`, branch and delay-slot behavior, LL/SC, VFPU branches and the kernel interrupt handler.
- The pinned audit reports 440 pending pairs, of which 323 are unregistered, 114 have partial local behavior, and three are local placeholders. The three newly reviewed 6.60 imports enter the pending list. The equivalent SDK imports are recorded as aliases.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
