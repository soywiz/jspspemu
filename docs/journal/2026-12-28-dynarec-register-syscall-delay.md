# Preserve the JR target across a delay-slot syscall

## Problem

The dynarec recognizes a two-instruction `JR` and `SYSCALL` region as an import stub. This fast path assigned the return-address register to the PC for every `JR`, even when the instruction used a different source register. It also kept the target's low two bits. A syscall handler can reschedule the guest or clobber the temporary register containing the target, so the correct PC has to be committed before dispatching it.

## Change

Read the operand encoded by `JR` and clear its low two bits before invoking the syscall. The existing cycle check and syscall dispatch order are preserved. Jpcsp's interpreter selects the encoded register. PPSSPP also clears the low bits and commits the pending target before calling HLE from a delay slot. [Jpcsp JR](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/BcuState.java#L119) · [PPSSPP JR](https://github.com/hrydgard/ppsspp/blob/e454d4986d547aa8d6ac6a52cd858a0d49ff00c9/Core/MIPS/Interpreter.cpp#L361) · [PPSSPP syscall](https://github.com/hrydgard/ppsspp/blob/e454d4986d547aa8d6ac6a52cd858a0d49ff00c9/Core/MIPS/Interpreter.cpp#L237)

## Verification

The regression observed the unrelated return-address sentinel inside the syscall before the fix. It now checks the callback's PC and the resumed PC when `JR` uses either `$t0` or `$ra` with low bits set. The test also checks that the preceding linked jump is cleared. The web build, 827 unit tests, 12 server tests, and seven PSP fixtures on each of the interpreter, JavaScript, and WebAssembly CPU backends passed. The fixtures cover unaligned register targets, delay slots, link addresses, cache invalidation, and syscall scheduling.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
