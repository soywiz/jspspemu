# Resolve callable PSP exports through SystemCtrl

## Changes

- Implemented `159AF5CC` in both SystemCtrl libraries. The lookup searches registered guest function exports using the optional module and library filters. If a library supplies a matching HLE import, it allocates a callable MIPS syscall stub in guest kernel memory and reuses it on subsequent queries.
- The lookup follows the pinned PPSSPP search order for guest exports and normal HLE fallback. Missing symbols do not allocate memory or register syscalls.

## Verification

- Both guest modes initially failed at the missing import. They now load a test PRX with an executable export, verify the optional filters, run the returned guest function and HLE stub, and confirm the PRX export disappears after unloading. Both SystemCtrl library names return the same HLE address.
- The build, 954 unit tests, and 12 local server tests passed. `modules/unresolved/unresolved`, `modules/startoptions/startoptions`, and `modules/loadexec/loader` passed on the JIT and interpreter. Those captures use the regular PSP module APIs. The guest regression exercises SystemCtrl directly. Loading a physical custom firmware image remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
