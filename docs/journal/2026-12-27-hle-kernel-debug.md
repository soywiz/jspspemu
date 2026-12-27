# Kernel debug boot and operation queries

## Change

- Restored the two firmware NIDs for individual DIP switches, both whole-word queries and the tool and disc mode queries. They report the emulated retail UMD configuration. The individual bit query rejects indices outside the 64-bit switch range.
- Restored independent registration and retrieval of the SM1 and DECI2 operation tables. SM1 validates the documented 60-byte guest range. The DECI2 value is opaque, as in Jpcsp `00ac4d6`. Default getters tolerate older snapshots predating those registrations.
- Existing `Kprintf` output still uses the emulator device. The references leave most debug I/O and handler registration unsupported. DIP switch writes, devkit DVD behavior and debug transports have no hardware verification in this checkpoint.

## Verification

- All 11 restored NIDs were exercised through guest imports on JIT and interpreter. Four regression cases failed on missing imports before the change and passed on both backends afterward. The Node suite passed 761 of 761 and the two module-loader PSP fixtures passed. `npm run build` and `git diff --check` passed.
- The audit reports 807 missing reference candidates. Of the 235 entries from the recovered addition list initially absent on current main, 31 remain unresolved.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
