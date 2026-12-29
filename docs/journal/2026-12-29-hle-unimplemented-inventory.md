# Record pending HLE imports by library and NID

## Problem

The audit could list pending imports on demand. A checkout alone had no complete list of those pairs, and the audit status mixed the state of local implementation with findings about the two reference emulators.

## Change

The checked-in [pending HLE inventory](../hle-unimplemented.tsv) records one row per library and NID. Its `Implementation` column marks all pending pairs as `Not implemented`. The JSPspEmu column identifies explicitly unimplemented imports, and the review columns record the limitations of partial implementations and the provenance of reference-only names. Existing partial handlers still run when called by a PSP program.

Regenerate the inventory from the PPSSPP `29f0a23` and Jpcsp `00ac4d6` source trees.

```sh
npm run -s hle:compare -- /path/to/ppsspp /path/to/jpcsp --pending > docs/hle-unimplemented.tsv
```

Add `--json` for the same rows in JSON, `--module=sceUtility` to inspect one library, or `--missing` to list pending pairs without a registration. Completeness is relative to the pinned reference inventory and the firmware checks in the review ledger.

## Verification

- The TSV and JSON agree on 509 unique pairs in 102 libraries. All 294 runtime markers are represented, including the three decorated Game Sharing stubs. The other 215 pairs have partial behavior. The missing-registration query returns zero pairs.
- `sceUtility` has 40 explicitly unimplemented pairs and 15 with partial behavior. The catalog test checks that explicitly unimplemented declarations return the unlinked-library error, and the guest loader tests exercise replacement of an unimplemented import by a guest export.
- The coverage test asserts the implementation marker for missing, stubbed and partial imports, while checking that the partial handler and review survive. The build, 1,432 unit tests and 14 serving checks passed.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
