# Implement Media Engine audio decoder imports

## Changes

- Registered `81956A0B`, `6AD33F60`, and `9A9E21EE` in `sceMeAudio_driver`. The imports use the existing audio codec engine for work-size calculation, initialization, and frame decoding. They check the driver context marker and translate decoder errors to driver status numbers, including after a timed wait.
- Jpcsp combines the size check with EDRAM allocation. The uOFW `me_wrapper` and `avcodec` call paths show a separate `sceAudiocodecGetEDRAM` operation. The driver now reports the required bytes without allocating, and Decode requires the caller-provided EDRAM address. The firmware catalog confirms the driver library for all three imports.

## Verification

- Both guest modes failed on the missing Decode import before the change. The first test input included an ADTS header and returned a codec error on both modes. The upstream audiocodec fixture passes raw AAC access units, so the test now covers the rejected header and strips it for valid frames. Both modes verify driver status, frame lengths, preroll, nonzero bounded PCM output, and decoder invalidation after EDRAM release.
- The build, 932 unit tests, and 12 local server tests passed. `audio/audiocodec/at3errors`, `audio/audiocodec/at3param`, `audio/audiocodec/basic`, and `audio/audiocodec/context` passed on the JIT and interpreter. Those captures use the public API. The driver fixture exercises AAC directly. Physical driver timing and hardware-specific error translations for the other codecs remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
