# PSP digest and SFMT exports

## Change

- Ported six `sceSfmt19937` entry points from the recovered checkpoint. The state and cursor live in the guest context. Single draws, array seeds and bulk fills share the same state transitions. The main branch's MT19937 implementation stays in `UtilsForUser`.
- Bound four `sceMd5` entry points and `sceSha1Digest` to the current guest hash implementation. The new libraries have distinct NIDs and use the same context layout exercised by the existing firmware fixtures.
- Added contiguous guest-range validation for SFMT state and arrays. Main RAM checks use the configured size. Scratchpad and VRAM use their mapped bounds.

## Verification

- The four new tests first failed on missing imports. They pass through Allegrex `jr` and `syscall` stubs on both the JavaScript JIT and interpreter. An initial interpreter failure came from ending a test-only CPU state with the thread-exit sentinel. Using the executor's interrupt-return sentinel exercised the syscall without requiring a running thread.
- Compared SFMT scalar, seeded and bulk outputs with the C implementation in PPSSPP `29f0a23`, including continuation after a 628-word fill. Digest tests cover one-shot and streaming MD5, SHA-1 and an invalid source without an output write.
- `hash/md5ctx`, `hash/sha1ctx`, and `hash/mt19937ctx` passed in both backends. `npm run build` passed and the Node unit bundle passed 704 of 704 tests.
- Registered `sceMd5` NIDs `19884A15`, `4876AFFF`, `98E31A9E`, `A30206C2`; `sceSha1` NID `B94ACDAE`; and `sceSfmt19937` NIDs `161ACEB2`, `B33FE749`, `D5AC9F99`, `DB025BFA`, `DD5A5D6C`, `EE2938C4`. The reference audit now reports 1,007 unregistered candidates. The three Jpcsp `sceSha1` block NIDs are marked unimplemented in the reference.

## Remaining risks

The SFMT vectors come from the reference C library. There is no hardware-generated SFMT fixture in the checked-in PSP autotests. Address error tests cover the guest boundary and do not establish exhaustive firmware error handling.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
