# Read wrapped MPEG private data across ring refills

## Changes

- `sceMpeg/D4DD6E75` consumes private substream data registered with stream type 5. It reads a big-endian size even when the four-byte field spans PES packets, copies fragments into the caller's ES buffer, and retains the access unit's timestamps and progress across calls. It reports the parsed payload pointer using the existing MPEG header parser and clears partial progress on stream flush. [Jpcsp private stream behavior](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMpeg.java)

## Verification

- Both guest modes first failed at the missing import. The guest regression now sends a length field and payload over three ring puts, including reuse of a physical sector. It checks each reported size, the original timestamp, the final pointer, exact output bytes, and resuming a fresh frame after flushing unfinished data.
- The build, 1022 unit tests, and 12 local server tests passed. `video/mpeg/basic`, `video/mpeg/avcdetail`, and `video/pmf/pmf` passed in both engines. The private import regression uses constructed PES packets. Timing and other private stream formats on physical PSP hardware remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
