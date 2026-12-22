# Decode raw ATRAC packets through the firmware 6.20 imports

## Problem and change

A game supplying one packet per call could allocate an ATRAC ID but could not initialize or decode without a RIFF file. The two missing imports now use the same [ATRAC decoders](../../src/hle/module/sceAtrac3plus.ts) as file playback. A raw ID retains synthesis history, reports compressed and PCM byte counts, records low-level state in the guest context and skips file preroll. The headerless 192-byte ATRAC3 formats use the channel count to distinguish joint stereo from mono.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/AtracCtx2.cpp#L1165-L1204) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceAtrac3plus.java#L1638-L1693) both decode a single packet and preserve decoder state. We report invalid pointers and codec failures explicitly. Both the exact errors and Media Engine timing need hardware verification.

## Verification

The [import regression](../../test/hle/atracTest.ts) failed on absent NIDs before implementation. It now checks four consecutive packets from each of sample.at3 and test_mono.at3, the guest context, counts, output boundaries, invalid arguments and managed calls. Build, 600 unit tests and 11 server checks passed. An unrelated asynchronous UMD timing assertion failed once during a concurrent video suite and passed on reruns.

An initial direct comparison with FFmpeg's signed 16-bit output failed. Comparing every sample of frames two through four gave correlations of +1.000000 for stereo ATRAC3+ and −1.000000 for mono ATRAC3. These existing decoders yield approximately 31/32 amplitude and opposite mono polarity respectively. The test checks individual samples after accounting for those fixed differences. FFmpeg is an independent waveform reference and cannot establish the PSP's exact gain or polarity. No global gain or polarity change was made.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
