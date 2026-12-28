# Run KUBridge calls through the PSP CPU

## Changes

- Implemented `KUBridge/9060F69D`. It validates the guest function, stack, and argument record before dispatch. The first eight arguments are passed in registers, the remaining four on the stack, and the two result words are written after returning to the caller. The completion callback can be serialized in emulator snapshots.
- The pinned PPSSPP function defines twelve argument slots but passes eight to its dispatch helper. The emulator's existing PSP EABI reads arguments nine through twelve at the stack pointer. The guest regression checks those positions and both result registers.

## Verification

- Both guest modes initially failed at the missing import. After implementation, the JIT fixture needed the regular CPU dispatcher to reach the callback return block. One invocation of the import-stub executor only ran the first compiled block. Both modes now verify the sum of twelve distinct arguments, the second result register, rejection of invalid pointers, and restoration of the caller's stack and registers.
- The build, 936 unit tests, and 12 local server tests passed. `threads/callbacks/nested`, `threads/callbacks/afterwait`, and `modules/startoptions/startoptions` passed on the JIT and interpreter. Those captures use the regular PSP callback APIs. The KUBridge fixture tests the exact custom firmware import. Direct measurements on custom firmware hardware remain unavailable.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
