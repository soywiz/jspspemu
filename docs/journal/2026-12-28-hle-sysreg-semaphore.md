# Main CPU and Media Engine semaphore

## Change

- Implemented the `sceSysreg_driver` try-lock and unlock families for the shared hardware semaphore. The main CPU and Media Engine each control their own ownership bit in `0xBC100048`. Lock acquisition fails if the other processor holds it, and unlock clears only the caller's bit. Guest imports and direct register writes share the same ownership state.
- The register semantics follow PPSSPP's lowio and Media Engine MMIO implementation. Jpcsp lists the two base imports as unimplemented.

## Verification

- Both guest engines originally failed on the missing `0143E8A8` import. The regression now executes all ten imports from main CPU guest code and runs actual secondary MIPS syscalls and register writes. It checks contention both ways, repeated acquisition, the effect of releasing the other processor's lock, and register readback.
- Build, 877 unit tests, and 12 local server tests passed. Four PSP fixtures passed on the JIT and three passed on the interpreter. The pinned inventory fell from 557 to 547 unresolved candidates. The semaphore ownership sequence was verified in the emulator using both virtual processors. No physical semaphore trace was available.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
