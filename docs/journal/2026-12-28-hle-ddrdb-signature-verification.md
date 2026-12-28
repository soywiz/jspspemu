# Verify caller-supplied DDRDB signatures

## Changes

- `sceDdrdb_driver/E27CE4CB` verifies a 40-byte signature over the caller's 20-byte digest and 40-byte public point. The handler uses the existing locked Noble implementation and the public KIRK verification curve. Invalid buffers, signatures, or points return the DDRDB operation error. The firmware catalog places the export in `sceDdrdb_driver`, while Jpcsp lists it under the `sceOpenPSID` Java class. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/openpsid.prx_sceDdrdb_driver.html) · [Jpcsp adapter](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceOpenPSID.java) · [Pinned libkirk](https://github.com/hrydgard/ppsspp/blob/29f0a23/ext/libkirk/kirk_engine.c)

## Verification

- Both guest modes first failed at the missing import. They now accept a valid synthetic signature and reject an altered digest, a zero signature component, an invalid public point, and a truncated key buffer. The pinned C libkirk verifier independently accepted the synthetic signature and rejected the altered digest.
- The first build rejected BigInt literal syntax under the TypeScript target. BigInt string construction keeps the project's target in place. After rebasing onto `a316c130`, the build, 1011 unit tests, and 12 local server tests passed. `hash/hash` and `hash/sha1ctx` passed in both engines. The PSP signature import itself is exercised by the synthetic guest fixture.
- Both lockfiles passed their package manager checks. `@noble/curves` is a direct dependency at the same version already used transitively by `nostr-tools`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
