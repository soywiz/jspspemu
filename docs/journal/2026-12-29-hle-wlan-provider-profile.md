# Report wireless provider and EAP settings to PSP programs

## Problem

Utility selector 24 always read as zero and could not be set through the firmware profile editor. APCTL rejected the documented EAP and wireless provider information selectors even after association. The pinned references identify the utility selector and show 32-bit outputs for both APCTL fields. [PPSSPP utility selectors](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1433) · [PPSSPP APCTL fields](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNet.cpp#L1520) · [PSPSDK field definitions](https://pspdev.github.io/pspsdk/pspnet__apctl_8h_source.html)

## Change

The shared utility profile editor accepts wireless configuration values from zero to three. The public and internal getters return the stored value. The existing profile transaction preserves it during copies and reloads, and profiles written before this field existed still read as zero. APCTL selectors 16 and 18 write the EAP type and wireless provider flag from the profile captured at association. APCTL treats a nonzero configuration value as a provider profile. The exact mapping of firmware values one and three, physical PSP validation, and live hotspot and EAP authentication remain open.

The inventory remains at 509 pending pairs across 102 libraries. It records 294 explicitly unimplemented imports, 215 partial imports and zero missing registrations.

## Verification

- The previous revision fails the three new guest regressions with `0x80110604` when setting selector 24. After adding the implementation, the first test run advanced the clock and dispatched only one pending timer, which left APCTL joining. Draining the due timers reaches the intended association state.
- All 15 focused profile tests pass. The new cases exercise the real guest imports for profile editing, copy, reopen and both APCTL libraries. They check four-byte writes, legacy defaults, invalid arguments, preservation of the active association's profile and a reconnect using the edited data.
- A standalone MIPS ELF validates the utility imports through the normal Node CLI on dynarec, interpreter and Wasm. The web build, 1,435 unit tests and 14 serving checks passed.
- All five PSP captures passed on each engine. The selection covers `net/adhoc/apctl`, `net/adhoc/apctlinit`, `net/inet/apscan`, `net/inet/apscan2` and the paired `net/inet/pair/lan` test.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
