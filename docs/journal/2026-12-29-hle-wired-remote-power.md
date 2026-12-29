# Emulate wired remote power and wake callbacks

## Problem

Jpcsp lists the wired remote callbacks under its Syscon Java class, while firmware exports them through `sceSyscon_driver`. The user HPRM queries had no source of remote presence or key input. The firmware maintains a signed requested power byte and separate power and wake status bits. The two callbacks pass the changed level and caller argument under the GP captured at registration. [uOFW Syscon implementation](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c#L1075) · [Firmware aliases](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c#L3405) · [PSPSDK HPRM keys](https://pspdev.github.io/pspsdk/psphprm_8h.html)

## Change

Both named firmware generations expose the remote power control, status queries and GPIO callbacks in the driver library. The emulator accepts a virtual remote attachment, key mask and wake level. HPRM reports attachment and reads the documented keys while the modeled rail is on. The wake level comes from the attached virtual remote independently of the power command, and detach releases it. Save states preserve the virtual input, power setting and registered handlers.

The virtual rail turns on immediately for a nonzero signed control byte. Physical startup and wake behavior, intermediate anonymous NID mappings, hardware latch behavior and a physical-remote backend remain unverified. The updated audit records 515 pending pairs in 102 libraries, with 294 explicitly unimplemented, 221 partial and zero unregistered. Six additional previously untracked behaviors are recorded as partial. Jpcsp's two misnamed library pairs remain documented with their actual firmware namespace.

## Verification

- The previous revision fails the three new guest regressions on unresolved `sceSyscon_driver/0x71AE1BCE`. All six HPRM tests pass with the implementation. Guest MIPS records GPIO arguments and GP, verifies duplicate-edge suppression and separate power and wake changes, and checks detach, cancellation, key gating, aliases and save-state restore.
- A standalone MIPS ELF executes the power callback by importing the driver through the normal Node CLI on dynarec, interpreter and Wasm. It checks the power register, an independent wake query and the callback's GP.
- The production build, all 1,438 unit tests and 14 serving checks passed. The captured `ctrl/ctrl`, `ctrl/sampling/sampling`, `power/power` and `power/volatile/trylock` cases passed in all three engines.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
