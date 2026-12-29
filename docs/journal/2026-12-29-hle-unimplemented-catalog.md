# Register all pending HLE imports

## Problem

The pinned PPSSPP `29f0a23` and Jpcsp `00ac4d6` audit had 458 pending library/NID pairs. Of these, 322 lacked registrations, 133 already had partial behavior and three had existing placeholder handlers. A direct registration lookup needed to distinguish a known unimplemented import from a handler with behavior.

## Change

Register the 322 absent pairs across 79 libraries from the pinned pending inventory. Declarations retain the exact reference library and NID, including library discrepancies and emulator-only entries documented in the review ledger. Each declaration exposes an explicit unimplemented flag and uses the existing unresolved-import path, which reports the symbol when called and returns `0x8002013A`. Loading a guest PRX can satisfy the import, and unloading it restores the unresolved syscall. Existing native functions retain precedence. The three Game Sharing placeholders keep their existing error result and carry the same unimplemented flag.

The reference audit reports unimplemented registrations separately from available implementations and absent registrations. The pending list still contains all 458 pairs. It shows 325 unimplemented registrations and 133 partial implementations. The missing-registration view is empty for the pinned candidates. A catalog of this snapshot and the source inventory used to generate it are part of the checkpoint.

## Verification

- The runtime census resolves every added library/NID to a marked handler and checks the unresolved error. Guest ELF tests cover an unimplemented-only library on JavaScript dynarec, interpreter and Wasm, including replacement by a loaded PRX, fallback after unload and restoration of both states. The original unknown-library regression also passes.
- The first suite run exposed assertions that expected an absent entry in a different firmware namespace or identical wrapper objects for unrestricted aliases. These checks now verify the correct semantics. The alternate namespace exposes an unimplemented declaration, and font aliases still share the same HLE provider and real export.
- After rebasing onto the audio capture change in `5282016a`, the production build, 1,377 unit cases and 12 serving checks passed. Eight captured PSP cases passed on each CPU backend. The WebGPU case required Metal access outside the sandbox. A MIPS ELF opened in the normal headless loader verifies the unresolved return, the existing Game Sharing error, and a working character length import on each backend.
- A runtime audit against the pinned sources preserves the complete pending pair set and every implemented symbol. The catalog generator reproduces the checked-in declarations from the pre-registration inventory.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
