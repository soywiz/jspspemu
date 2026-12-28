# Locate private MPEG frame header sections

## Changes

- Implemented `sceMpeg` NID `C345DED2` using the six modes in the pinned Jpcsp implementation. It calculates addresses from the header flags, including the backward reference stored as an unaligned big-endian word. It validates memory before reading or returning an address.
- PPSSPP's entry has no handler. This change covers the standalone header query. The private packet extraction exports that can feed the query are separate pending candidates.

## Verification

- New MIPS tests failed on the missing NID in both backends. They now pass for all six modes, absent sections, an unaligned header, and truncated guest memory.
- The build, 915 unit tests, and 12 local server tests passed. `video/mpeg/basic`, `avcdetail`, `decodeend`, and `ringbuffer/avail` passed on the JIT and interpreter. An initial run selected a ringbuffer fixture name without a PRX. The subsequent runs selected the existing capacity fixture.
- The pinned PSP captures check the neighboring MPEG paths. The private header query has a constructed guest fixture because a hardware capture using this import was unavailable.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
