# Expose the emulated fuse identity through Sysreg

## Changes

- `sceSysreg_driver` exports the fuse ID and configuration reads. The 64-bit ID uses both Allegrex return registers. Both imports and the three read-only MMIO words refer to the same virtual hardware values, using Jpcsp's synthetic ID and default profile. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/lowio.prx_sceSysreg_driver.html) · [Jpcsp Sysreg](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceSysreg.java) · [Jpcsp MMIO](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/memory/mmio/MMIOHandlerSystemControl.java)

## Verification

- The guest fixture failed at the missing ID export in both engines before the change. It now checks both imports, the split return value, and preservation of the emulated values after MMIO writes.
- The build, 1006 unit tests, and 12 local server tests passed. `me/audiofifo/audiofifo` and `me/vram/vram` passed on the JIT and interpreter. Those captures exercise adjacent Media Engine behavior. The virtual profile represents one documented configuration, and fuse values from other hardware revisions were outside the fixture's coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
