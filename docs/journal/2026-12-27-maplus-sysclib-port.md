# Port Sysclib exports needed by Maplus

## Problem

Maplus reached `SysclibForKernel.memset` after system event registration. The same guest module imports `memcpy`, `strncmp`, and the unsigned 64-bit quotient and remainder helpers. The kernel and user Sysclib implementations already existed on the recovery branch.

## Change

Ported the Sysclib implementation and guest ABI tests from recovery commit `cb4963e8`. The port includes the guest memory range check used by the library, integer formatting and unsigned arithmetic, and the matching user library exports. The two compiler arithmetic imports use the existing `Integer64` register pair representation.

## Verification

- The six imported guest tests first failed on missing Sysclib exports. All six passed after the port on the interpreter and JavaScript JIT.
- All 709 unit cases and 12 isolated-server cases passed. The `misc/libc` PSP autotest and the browser build also passed.
- In Chrome at 4×, Maplus passed the C library calls and reached `sceUsbBus_driver.sceUsbbdRegister` (`0xB1644BE7`). The disc stays in `@untested` pending map interaction.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
