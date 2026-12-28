# MPEG stream flush and AVC access-unit mode

## Change

- `sceMpegFlushStream` drops the selected stream's prepared and buffered access units, moves its reader to the producer's current position, and updates ring capacity. Other stream readers continue from their own positions.
- `sceMpegChangeGetAvcAuMode` implements the stream descriptor flag used by firmware mode 2. This mode consumes the access unit and returns its metadata while suppressing preparation of a decode-ready unit. Mode 0 restores the normal copy behavior.

## Verification

- Guest regressions first failed on the missing firmware import after populating the MPEG ring through a MIPS callback. Both backends now flush an independent synthetic audio sector while preserving a video access unit from the PSP fixture. They also verify mode validation, mode 2, and the absence of a decode-ready unit in that mode.
- The first fixture used a shift instruction that the test assembler encoded as a jump. Using multiplication in the guest copy callback isolated that assembler limitation from the HLE. The production change does not depend on the assembler.
- Build, 848 Node tests, and 12 local server tests passed. Four PSP MPEG playback and ringbuffer fixtures passed on the JIT and two passed on the interpreter. The pinned audit reports 652 unresolved candidates, down two from the MP4 AAC checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
