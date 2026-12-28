# Include reviewed firmware aliases in the pending HLE inventory

## Problem

The pending audit started from the pinned PPSSPP and Jpcsp library/NID union. A verified local registration could therefore be absent from the pending list when the references used a different library or omitted the newer NID. This hid two driver aliases from earlier work and the two Syscon power-status exports added with battery detection. Their partial behavior was recorded in the ledger.

## Change

The pending path now checks local placeholder and partial-behavior ledger entries that fall outside the reference union against the emulator's runtime registration table. It reports the entries that resolve, with empty source columns where neither reference has that exact pair. The regular reference comparison still uses its pinned reference union. Missing-only filtering still reports the same unregistered reference list.

## Verification

- The regression first omitted a driver export that shared a NID with a distinct user export. It now includes that driver row while excluding an unregistered ledger row and a verified driver row. All five inventory unit tests passed. The project build, 1,158 unit tests, and 12 serving tests also passed.
- The real pinned inventory now reports 411 rows: 368 unregistered pairs, 10 local placeholders, and 33 partial implementations. The four newly visible entries are `scePower_driver/0x67492C52`, `scePower_driver/0x9B44CFD9`, `sceSyscon_driver/0x22240B41`, and `sceSyscon_driver/0xFC32141A`. Byte comparisons passed for the missing-only TSV and the complete reference-union JSON. The Syscon module filter returns its two additional rows in JSON.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
