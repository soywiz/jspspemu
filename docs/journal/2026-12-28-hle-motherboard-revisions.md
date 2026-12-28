# PSP motherboard revision exports

## Change

- The firmware driver exports return the Tachyon, Baryon, and Pommel revisions used by Jpcsp for the emulated PSP-1000 and PSP-2000. The PSP-1000 uses Jpcsp's TA-081 profile. The identification calls, model API, and NAND geometry use the same model table.
- The two Syscon output-pointer calls check the destination before writing the 32-bit revision. The reference reports the three Syscon calls and one Sysreg call under its Java class names. The exports resolve in `sceSyscon_driver` and `sceSysreg_driver`.

## Verification

- Guest regressions first failed on the missing clock and board identification import. Both CPU backends now read all four actual firmware imports on both models and check valid writes, pointer errors, adjacent guest memory, and the library name.
- Build, 838 Node tests, and 12 local server tests passed. Three PSP kernel memory, module, and Memory Stick fixtures passed on the JIT and two passed on the interpreter. The PSP fixture set has no direct motherboard identification case.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
