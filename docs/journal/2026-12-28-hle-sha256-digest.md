# Expose the PSP SHA-256 digest import

## Changes

- Implemented `sceSha256` NID `318A350C` with a signed input length and a 32-byte digest. Both spans are validated before guest memory changes. The implementation uses the same pinned `@noble/hashes` version already present in the dependency graph.
- Jpcsp lists additional streaming calls as unimplemented. This change covers the shared one-shot export.

## Verification

- Both guest import tests initially failed because the NID was missing. They now pass for empty input and the standard 56-byte vector, verify unaligned and overlapping buffers, and reject negative lengths and spans outside guest memory without writing the output.
- The build, 912 unit tests, and 12 local server tests passed. The pinned `hash`, `md5ctx`, `sha1ctx`, and `mt19937ctx` captures passed on the JIT and interpreter. Those captures exercise neighboring PSP interfaces. The new import has its own guest fixture because the pinned catalog has no SHA-256 capture.
- After incorporating the concurrent Wasm VFPU change, the build, 913 unit tests, and 12 local server tests passed. All four hash captures passed again on each backend. The Wasm prefix and conversion captures passed.
- npm accepted the frozen dependency graph in an offline dry run. The first pnpm check could not reach the registry for lockfile verification. A separate temporary workspace passed the frozen lockfile check once registry access was available.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
