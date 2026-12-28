# Advance an AVC stream to its next recovery packet

## Changes

- `sceMpegNextAvcRpAu` now searches the selected AVC channel's private stream 2 markers, discards that channel's earlier PES data, and resets its guest stream fields. A marker remains eligible until playback consumes its first access unit. A missing marker drains currently available AVC data and returns `0x80618004`. Jpcsp uses circular PES order for the same operation. PPSSPP's entry is unimplemented. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMpeg.java) · [PPSSPP](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceMpeg.cpp)
- The video reader retains elementary bytes until the prefetched access unit is consumed. Seeking can discard bytes on either side of a ring wrap and preserve bytes past a marker embedded in the prefetch. Normal playback keeps Annex B framing and its existing ring accounting.

## Verification

- Both guest modes first failed at the missing import. The regressions verify the error for an audio stream, no-marker draining, field resets, channel selection, repeated advances, ring reuse, and access-unit timestamps when the marker was already parsed during prefetch. The fixture runs the ring callback in its active guest callback state and retries a read after prefetch because it disables dispatch delays.
- An initial implementation treated each recovery packet as an Annex B delimiter. It shifted a reported ring sector in `video/mpeg/basic` and failed `video/pmf_simple/pmf_simple`. Keeping marker offsets alongside the existing Annex B parser resolved both captures.
- The build, 1002 unit tests, and 12 local server tests passed. All six captures passed on the JIT and interpreter. Those were `video/mpeg/basic`, `video/mpeg/avcdetail`, `video/mpeg/decoderepeat`, `video/pmf/pmf`, `video/pmf_simple/pmf_simple`, and `video/psmfplayer/getvideodata`. The explicit recovery call is covered by the guest fixture. Its hardware latency has not been measured.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
