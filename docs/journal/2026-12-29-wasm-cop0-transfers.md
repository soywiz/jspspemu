# Keep CPU control register transfers inside Wasm

## Problem

COP0 data and control transfers, interrupt enable transfers, and the SPECIAL3 no-op stopped Wasm blocks. The MFIC and MTIC opcode masks also placed the general-purpose register in the wrong field, although the generated decoder could distinguish the opcodes without checking that field.

## Change

Wasm emits the SPECIAL3 no-op and keeps the control transfers in the block through the existing state accessors. Those accessors remain responsible for the COP0 register banks and the interrupt manager. MFIC and MTIC now record the general-purpose register in bits 20–16 in the opcode table. The timing and exception behaviour of COP0 remain shared across backends.

## Investigation notes

PPSSPP revision `29f0a23` reads the interrupt flag as 0 or 1 and uses only bit 0 for MTIC. Jpcsp revision `00ac4d6` reads the same register field but tests the full value on writes. The PSP hardware output for `intr/mfic` confirms the bit-0 behaviour. PPSSPP also models a running COP0 Count and a media engine register bank. This change uses the emulator's existing COP0 semantics.

## Verification

- Both new regressions failed before the change because the compiled block could not run the sequence. Both now pass with shared memory and with the headless memory bus. The tests cover the two COP0 banks, writes from zero, reads to zero, bit-0 interrupt updates, and MTIC in a branch delay slot.
- The emitter audit accepted 249 of 258 representative decoded instructions, up from 242, and 221 delay-slot forms, up from 214. A representative word does not establish coverage of every encoding.
- The build, 1,282 unit cases, and 12 serving checks passed. Five hardware fixtures passed with both Wasm and the interpreter: ERET, LL/SC, MFIC, interrupt dispatch, and pending interrupts while disabled. The serving check needed an unsandboxed retry to bind an ephemeral loopback port. An initial fixture selector named an absent ALU binary and was replaced by the pending interrupt fixture.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
