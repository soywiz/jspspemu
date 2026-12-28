# PCM access units from PSMF ringbuffers

## Change

- Implemented `sceMpegGetPcmAu` (0x8C1E027D) using the PCM private-stream header and frame layout from Jpcsp 00ac4d6. The reader assembles a complete 160- or 320-byte frame across sectors, preserves its PES timestamps and format byte, and copies the original PCM bytes to the guest access-unit buffer. PCM and ATRAC channel numbers are tracked independently.
- A read with insufficient input returns the MPEG no-data error. An invalid output address leaves the pending frame available for retry. The guest stream's skip flag consumes a frame and returns its metadata without writing PCM bytes.

## Verification

- The software JIT and interpreter initially failed at the missing import. Both now pass a guest regression using an actual MIPS ringbuffer callback. It checks a frame split across sectors, a nonzero frame offset, two frames in one sector, timestamps, output bounds, retry after an invalid address, and skip mode.
- The pinned PSMF fixture supplies real AVC packets. The test prepends synthetic PCM and ATRAC packets because the available playback fixtures did not contain PCM. Partial-copy behavior on physical PSP hardware remains unverified.
- Build, 848 Node tests, and 12 local server tests passed. Four PSP MPEG playback and ringbuffer cases passed on the JIT and two passed on the interpreter. The pinned audit reports 651 unresolved candidates, down one from the preceding checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
