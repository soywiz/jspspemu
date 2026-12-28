# Expose the bounded DDRDB SHA-1 digest

## Changes

- `sceDdrdb_driver/40CB752A` computes the standard 20-byte SHA-1 digest using the existing guest hash implementation. The input limit is 2048 bytes, as defined by uOFW. Bad guest ranges or sizes return the Jpcsp operation error without writing a digest. The firmware exports this NID in `sceDdrdb_driver`, while the annotated Jpcsp class is `sceOpenPSID`. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/openpsid.prx_sceDdrdb_driver.html) · [Jpcsp digest adapter](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceOpenPSID.java)

## Verification

- Both guest modes first failed at the missing import. On the first implementation the generic pointer adapter could expose excess capacity near the end of RAM. The regression now checks explicit PSP address bounds, the empty and maximum-sized known digests, adjacent bytes, and the original library boundary.
- The build, 972 unit tests, and 12 local server tests passed. `hash/hash` and `hash/sha1ctx` passed on the JIT and interpreter. Those captures use the shared hash implementation. The dedicated guest fixture verifies the DDRDB import.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
