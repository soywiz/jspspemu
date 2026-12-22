# Compare runtime HLE dispatch with two source inventories

## Problem

The local name database misses imports present in the reference emulators. A name match also hides missing exports under a different library or firmware version.

## Method

Run `npm run -s hle:compare -- /path/to/ppsspp /path/to/jpcsp` with local checkouts. Add `--module=scePsmf --missing` for individual NIDs, `--all` for placeholder entries, or `--json` for machine-readable results. [The command](../../utils/compare_hle.ts) resolves imports against a fresh emulator through ModuleManager, including its library aliases.

The [reader](../../utils/hle_reference.ts) follows [PPSSPP registrations](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/HLETables.cpp), including shared tables and firmware NID aliases, and [Jpcsp annotations](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/HLEModuleManager.java#L743-L755), including stacked versions and module overrides. It skips symbolic internal calls and FakeSysCalls. Candidates have a PPSSPP handler or a Jpcsp annotation without HLEUnimplemented.

## Baseline at fafe25e4

| Library and NID pairs | Total | Resolved | Missing |
| --- | ---: | ---: | ---: |
| All numeric entries in the inventory | 5,001 | 1,044 | 3,957 |
| Candidates from either reference | 2,334 | 1,036 | 1,298 |
| Candidates from both references | 1,001 | 768 | 233 |

PPSSPP contributes 1,962 candidates and Jpcsp contributes 1,373. A label can describe a stub, a helper private to one emulator, or a full implementation. For example, PPSSPP registers sceFontCalcMemorySize but logs UNIMPL. Jpcsp marks some partial implementations as unimplemented. Use the individual records to guide review. Registration alone establishes neither correctness nor actual game usage.

## Verification

Checked all 124 C++ table declarations and 4,273 numeric Java annotations against the local checkouts. The tests cover shared tables, null handlers, overrides, firmware aliases, and matching unsigned IDs across libraries. The build, 594 unit tests, 11 server checks, JSON export and per-module missing report passed. New registration syntax may require parser changes.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
