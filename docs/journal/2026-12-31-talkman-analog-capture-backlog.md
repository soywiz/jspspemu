# Drop stale microphone audio after an idle analog capture

## Problem

The browser microphone kept a one-second PCM queue even when the guest had gone without an analog capture. In the TalkMan recognition checkpoint, the first reads started with 42,570–48,000 queued host samples at 48 kHz. A new recording could read samples received before the guest asked to record.

## Change

Record when an analog capture finishes on the guest clock. When a new analog capture follows an idle interval longer than 25 ms, keep at most 25 ms of pending browser PCM. This is roughly one worklet block at the common 44.1 and 48 kHz source rates. Keep the queue and fractional resampling position across adjacent guest captures. USB and camera microphone capture use their existing paths.

An initial variant trimmed at every analog capture. In Chromium, the first synthetic utterance then produced no nonzero writes in the sampled window. The final change preserves the live queue during back-to-back DMA transfers. Both [PPSSPP's input API](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceAudio.cpp) and [Jpcsp's audio input path](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceAudio.java) provided references for analog capture. The queue limit accounts for the emulator's browser worklet delivery.

## Verification

- The new regression seeds a wrapped, one-second microphone queue, then starts a 7,040-sample analog capture. The old implementation returned `-16384` from the stale samples. The fixed implementation returned `4096` from the recent samples. A consecutive capture preserved the previous buffer tail. A later capture after a 30 ms idle interval started with the new samples.
- The build, 1,813 unit tests, 15 web checks, and Wasm PSP fixtures `audio/sceaudio/input` and `audio/sceaudio/datalen` passed.
- The TalkMan Spanish recognition checkpoint received nonzero signed PCM in all six headless WebKit and Chromium attempts with the final change. Both runs used dedicated Wasm with zero JavaScript dynarec compilations and zero Wasm failures. TalkMan rejected both synthetic voices in the recognition exercise and continues to need verification with a real speaker. The test only establishes microphone capture, queue behavior, and game progress to the recognition result.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
