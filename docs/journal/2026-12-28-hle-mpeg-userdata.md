# MPEG userdata access units

## Change

- Implemented `sceMpegGetUserdataAu` (0x01977054) for registered PSMF private substreams 0x20 through 0x2F. The demuxer reads the length and optional eight-byte result header, assembles the payload across PES packets, and writes the payload, size and timestamps to guest memory. It tracks userdata channels independently of AVC, ATRAC and PCM.
- The reader waits for the full header and payload. The emulator bounds the payload by the size reported by `sceMpegQueryUserdataEsSize` and uses the next timestamped packet to recover from an invalid length.

## Verification

- The guest test initially failed at the missing import on both engines. It now uses a MIPS ringbuffer callback with a synthetic userdata stream alongside real PSP AVC packets. It verifies channel filtering, a header split between PES packets, exact header and payload bytes, timestamps, output bounds, and an empty stream result.
- Jpcsp 00ac4d6 supplies the private-stream ABI and framing. PPSSPP 29f0a23 currently returns a no-data result. The pinned fixture catalog supplied no confirmed userdata packets for a physical PSP comparison.
- Build, 848 Node tests, and 12 local server tests passed. Four PSP MPEG playback and ringbuffer cases passed on the JIT and two passed on the interpreter. The pinned audit reports 650 unresolved candidates, down one from the preceding checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
