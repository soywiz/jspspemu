# Media Engine clock and reset driver exports

## Change

- Added the firmware families for the Media Engine bus clock and for the Media Engine, VME, and AVC resets to `sceSysreg_driver`. Each call updates the shared register, preserves unrelated bits, and returns the previous bit. Media Engine and VME reset use the existing CPU and VME reset paths.
- The pinned PPSSPP register definitions and uOFW's lowio implementation agree on the reset and clock masks. Four additional firmware aliases share the same handlers. The bus clock bit remains readable and writable through both processors. Its effects on physical bus access timing are unverified.

## Verification

- The missing export failed in both guest engines before implementation. The regression now checks all 35 NIDs with repeated writes and unrelated bits set, and starts and resets a secondary MIPS program through guest imports.
- An initial implementation treated the bus bit as a CPU execution gate. The hardware capture from `me/audiofifo/audiofifo` reached phase 6 after the secondary processor wrote `0x304` to the bus register, while the initial emulator change stopped at phase 1. The emulator now keeps execution running during that firmware bootstrap write, and the MIPS regression exercises the same write.
- Build, 873 unit tests, and 12 local server tests passed. Four PSP fixtures passed on the JIT and the two Media Engine fixtures passed on the interpreter. The runtime audit resolves 31 additional pinned pairs and reports 582 unresolved candidates, compared with 613 in the saved audit for the previous checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
