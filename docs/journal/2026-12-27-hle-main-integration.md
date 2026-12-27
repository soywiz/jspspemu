# Integrate the recovered HLE checkpoints with current main

## Change

- Resolved the recovery branch against `d58de77c`, including its GPS, legacy USB loading, Sysclib, system-event registration and GPU changes. The two Sysclib implementations and their fixture were identical. The integrated registry and test suite each register them once.
- Kept main's guest-memory system-event list and added dispatch over its existing traversal, plus the guest tests for mask filtering, GP, error returns and the busy byte. The shared import fixture supports main's standalone tests and the recovered tests that need a live emulator thread.
- Preserved main's range checks, including zero-length ranges, and exposed the available byte count needed by bounded kernel decompression.

## Verification

- `npm run build`, 771 Node unit tests and 12 local server tests passed. Thirteen paired PSP cases passed, covering module startup, callbacks, volatile memory, SHA-1, libc, network messaging, GE, audio, controller sampling and DMA.
- The pinned runtime audit reports 792 unresolved candidates after integration, down from 977 on `d58de77c`. Of the 658 entries in the historical recovery inventory, 636 now resolve and 22 remain unresolved. Candidate counts include reference stubs and do not measure verified hardware behavior.
- The complete 805-case fixture inventory was exercised on the earlier `6a2190b8` checkpoint. Integration at `d58de77c` was checked with the focused set above. Timing-sensitive cases retain the risks recorded with the earlier sharded run.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
