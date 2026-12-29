# Show live audio input in TalkMan conversation mode

## Problem

The TalkMan microphone indicator stayed flat while holding Square in Basic Conversation. In a headless Chrome replay with the browser microphone connected to synthetic speech, complete guest buffers contained signed PCM with a peak of 14,949. The game polled `sceAudioGetInputLength` on its main thread. All 156 queries returned zero because a new capture reset the count and the emulator published samples only at completion.

## Change

Track the start and destination of each PSP analog capture. When the game polls the acquired length, publish the samples for completed DMA blocks and return their count. A DMA block is 64 frames at 44,100 Hz and contributes 16 guest samples at TalkMan's 11,025 Hz. The completion callback writes the remaining samples. USB captures and analog captures restored from older states still use their completion callback. [PSP firmware audio driver](https://github.com/uofw/uofw/blob/master/src/kd/audio/audio.c#L1479) · [PSPSDK input length declaration](https://pspdev.github.io/pspsdk/pspaudio_8h.html)

![Flat TalkMan waveform while recording with the microphone active](images/2026-12-29-talkman-input-progress/before.png)

![TalkMan displaying the live waveform of the same synthetic speech](images/2026-12-29-talkman-input-progress/after.png)

Both frames are from the third sample during the same Basic Conversation recording, restored from the same state at 4× and captured with the same browser audio fixture. The animation phase differs slightly. The waveform is at the top right.

## Verification

The unit regression first failed with length zero at 300 ms. It now verifies that 3,296 samples are visible at that point, that the next sample is still untouched, and that completion writes the rest while preserving the published samples. The TalkMan replay on Wasm displayed the waveform and observed 185 nonzero input-length results between 4,768 and 7,008 samples. Pressing Square without connecting the browser microphone delivered no host samples. The browser test used muted output and a synthetic speech file.

The build and the PSP audio input fixture passed on Wasm, the interpreter and the JavaScript JIT. A save-state test restored a half-complete capture, preserved the acquired PCM and completed the remaining samples without retaining the live microphone stream.

The Basic Conversation recording indicator is verified. Recognition of spoken phrases and capture with a physical microphone remain unverified. TalkMan stays in the audio-issues category.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
