# Dispatch Allegrex reserved instructions through ExceptionMan

## Problem

A word rejected by the instruction decoder threw a host error while the interpreter executed it or while a recompiler scanned it. Guest exception handlers could handle `BREAK`, but they could never handle the reserved instruction exception. The PSP firmware uses cause 10 for this exception and dispatches it through the same ExceptionMan table. [uOFW exception causes](https://github.com/uofw/uofw/blob/master/include/exceptionman.h) · [uOFW exception dispatch](https://github.com/uofw/uofw/blob/master/src/kd/exceptionman/excep.S) · [PSP SDK debugger](https://github.com/pspdev/pspsdk/blob/master/src/debug/gdb-stub.c)

## Change

The execution decoder leaves a reserved word in the region until the CPU reaches it. The JavaScript dynarec calls the shared exception dispatcher at that instruction. Wasm hands the word, or the branch and its delay slot, to the interpreter. The dispatcher selects the cause-specific or default handler and writes EPC, Cause, EXL, and the saved v0 and v1. Without a guest handler the emulator reports the fault and stops the guest cleanly. Recognized instructions awaiting implementation report an explicit unimplemented-instruction diagnostic.

The interpreter now tracks the executed delay slot of a branch that falls through. This lets ExceptionMan record the branch address and set Cause.BD for both taken and untaken branches. Branch-likely annulment still skips the reserved word. When JavaScript dynarec resumes a state already inside a delay slot, it completes the slot with the interpreter before it enters a compiled block.

## Verification

- The regression reproduced the host decoder failure in all three backends, then exposed two follow-up faults. The interpreter and Wasm initially reported the slot PC for an untaken branch. The JavaScript dynarec initially lost the delay context when resuming at the slot. The final regression passes on all three backends, including after publishing the Wasm blocks.
- A MIPS ELF using actual ExceptionMan imports passed through Node headless mode on all three backends. It verifies cause-specific and default delivery, taken and untaken delay slots, annulment, and `ERET`. A portable state probe also restores a guest saved between an untaken branch and its slot on each backend.
- After rebasing onto the Memory Stick and game-data commits, the production build passed along with all 1,346 unit cases and 12 serving checks. Thirteen captured PSP fixtures passed per backend, covering `ERET`, branch and delay-slot behavior, Allegrex encodings, arithmetic, LL/SC, VFPU branches, and the kernel interrupt handler.
- The pinned audit records the added exception source under existing partial implementations. It reports 440 pending pairs, of which 323 are unregistered, 114 have partial local behavior, and three are local placeholders. The new ELF has no physical PSP capture. Decoder coverage and the other CPU exception sources remain open.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
