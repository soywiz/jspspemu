# Suspend and restore PSP subinterrupts

## Problem

The references identify the user suspend and resume imports but leave them unimplemented. Firmware suppresses CPU interrupts while it invokes the primary interrupt driver's control callback. The suspend callback writes a saved state value through the guest pointer, and the resume callback receives that value as an argument. [uOFW InterruptMan](https://github.com/uofw/uofw/blob/master/src/kd/interruptman/interruptman.c) · [Firmware callback structures](https://uofw.github.io/uofw/interruptman_8h_source.html)

## Change

The user and kernel imports suspend or restore the real enable state of registered subinterrupts on the modeled built-in lines. The kernel accepts the earlier and 6.60 NIDs. A primary handler registered by a guest can supply the firmware callback table through the 12-byte registration descriptor. The two imports invoke its suspend or resume callback with the appropriate pointer or token. They preserve the CPU-wide interrupt mask and forward the guest callback result.

The built-in path uses the emulated subinterrupt enable bit. Resident firmware drivers can encode a different mask in their saved token. Full firmware permission tables, callback GP behavior on a physical PSP and other operations in the guest driver callback table remain open.

## Verification

- The guest test initially failed on the missing user export. Its first driver fixture also kept pointers in caller-saved registers across a nested PSP syscall. Preserving those pointers on the guest stack required moving the adjacent generated callback to keep the code ranges disjoint. The final focused run passes all 25 tests, including nested suspension, user and kernel pointer checks, the driver token, and restore of both initial CPU interrupt states.
- A MIPS kernel ELF using the normal headless loader passes on JavaScript dynarec, interpreter, and Wasm. It observes the masked VBlank handler and fresh delivery after resuming. It also executes both commands through a guest driver descriptor and checks the value returned to the driver. A portable snapshot restores both the suspended VBlank slot and the guest driver callbacks on all three backends.
- After rebasing onto the Wasm COP0 change in `61d5344b`, the production build, 1,366 unit cases and 12 serving checks passed. Fourteen captured PSP cases passed on each backend, covering VBlank, CPU interrupt masking, pending delivery, GE, timers and clock settings.
- The audit of the pinned references reports 450 pending pairs, with 322 unregistered, 125 partial local behaviors and three local placeholders. The four newly reviewed partial pairs cover the user and 6.60 kernel imports. The older kernel names are verified aliases.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
