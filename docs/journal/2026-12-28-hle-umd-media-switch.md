# Report UMD media changes to PSP software

## Change

`Emulator.ejectDisc()` opens the virtual tray and `mountDisc()` inserts a disc. These operations deliver UMD drive callbacks and wake threads waiting for the matching drive status. `sceSysconGetUmdSwitch` and `sceSysconSetUmdSwitchCallback` expose the virtual lid state and its edges on `sceSyscon_driver`. A direct replacement keeps the lid closed while sending a UMD media change. The firmware export table places `0xD6C2FD5F` in `sceSyscon_driver`, while Jpcsp lists it under `sceSyscon`. [uOFW Syscon exports](https://github.com/uofw/uofw/blob/master/src/syscon/exports.exp) · [PPSSPP UMD transitions](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUmd.cpp) · [Jpcsp UMD status and callbacks](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUmdUser.java)

Mounted file and raw device handles share an insertion flag. Ejection retires those handles and returns `ERROR_UMD_NO_DISC` from reads, including a backing read still pending when the disc changes. Replacing the medium creates a new set of handles. Save states preserve the relationships between mounted media and open handles. Older snapshots without the insertion flag retain their previous drive behavior until explicit media control.

## Verification

- The new guest regression initially failed at the missing `sceSyscon_driver/0x138747DE` export. JIT and interpreter fixtures now exercise the imported Syscon and UMD calls, guest IRQ and drive callbacks, waiter release, and guest I/O before and after ejection. The test verifies that a read pending during ejection returns the PSP error without modifying its guest buffer, that an existing handle stays retired after replacement, and that restoring a checkpoint restores the original open handle. The UMD and ISO fixture bundle passed all 31 tests.
- The callback fixture uses the owner's callback CPU state because ThreadMan switches register state when invoking a guest callback. Returning zero keeps the callback registered for subsequent media changes.
- `npm run build` passed. `npm run unit_test` passed 1,091 unit tests and 12 server tests. The `umd/callbacks/umd`, `umd/wait/wait`, `umd/raw_access/raw_access`, `umd/io/umd_io`, and `modules/loadexec/loader` captures passed on the interpreter and Wasm.
- JIT passed all 808 integration tests on Deno 2.9.9 with macOS WebGPU. The six shards passed 241/241, 114/114, 114/114, 113/113, 113/113, and 113/113. This includes all six UMD captures and the LoadExec loader capture. The test bundle and the published `9ece2375` source differ only by a concurrently published journal entry.
- Physical lid polarity and insertion timing remain unverified on PSP hardware. The existing UMD drive-error latch still needs separate evidence. The pinned audit contains 420 pending pairs and retains Jpcsp's differently named library row for `0xD6C2FD5F` with its firmware export location recorded.
- The 2,334 pinned reference candidates gained 585 registrations since `d58de77c` and lost zero. The audit now finds 392 unregistered candidates, 10 registered placeholders, and 18 registered partial implementations.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
