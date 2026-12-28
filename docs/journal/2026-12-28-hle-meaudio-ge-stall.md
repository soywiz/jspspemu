# Update the current GE stall address from the POPS import

## Changes

- The 6.60 `sceMeAudio` import `E7F06E2B` now updates the active GE list's stall address through the normal GE queue. The worker path sends the same operation to its GE list processor. The firmware catalog puts this import in `sceMeAudio`. Jpcsp implements it as a write to the GE stall-address register from its `scePopsMan` class. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/popsman.prx_sceMeAudio.html) · [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/scePopsMan.java)

## Verification

- Four guest regressions first failed at the missing import. After adding the import, an initial 4 KiB test memory configuration put the guest trampoline outside RAM and left the first list stalled. Full PSP RAM lets both guest engines dispatch the call and confirms that each invocation releases only the current list, with and without the GE worker transport.
- After rebasing onto `94c39e20`, the build, 999 unit tests, and 12 local server tests passed. `gpu/ge/queue`, `gpu/ge/queue2`, and `gpu/ge/breakwait` passed on the JIT and interpreter. The guest regression exercises active lists. Idle MMIO readback and execution inside a PS1 title remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
