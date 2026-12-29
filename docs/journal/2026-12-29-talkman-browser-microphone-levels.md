# Keep the PSP input gain separate from browser microphone processing

## Problem

TalkMan continuously requested blocks of 7,040 mono samples at 11,025 Hz. Chrome enabled automatic gain, noise suppression and echo cancellation on the capture track. The emulated PSP codec then applied the gain requested by the game. With a quiet synthetic Spanish voice recording, the browser raised the source peak from 0.142 to 0.544 and TalkMan received clipped 16-bit samples.

## Change

Request microphone capture with those three browser processing options disabled. The AudioWorklet continues to deliver mono samples. The PSP codec supplies the guest-controlled input gain and noise gate. PPSSPP's `sceUsbMic.cpp` and Jpcsp's `sceAudio.java` both feed captured PCM into guest audio input. This change is limited to the browser capture path.

## Verification

- The new browser fixture first failed on the missing capture options. It passed after the change and also verifies that offering a microphone leaves it idle, synthetic PCM reaches the worklet, and closing capture stops its track.
- Replayed the same 48 kHz WAV at the Spanish voice tutorial using the Wasm backend in headless Chrome. Chrome reported all three processing options disabled. The peak delivered by the worklet was 0.142 in two runs. The analog input gain was 3.073 in both builds. A block that clipped 16 samples on the prior build peaked around 14,200 signed PCM units with zero clipped samples on the updated build.
- The production build passed along with 1,343 unit tests and 12 local HTTP checks. The `audio/sceaudio/input` PSP fixture passed on the published Wasm backend.
- A fresh profile with a second synthetic Spanish voice again reached the recognition attempt and delivered a complete 11,025 Hz block without clipping. Using the game's option to skip calibration, the profile then saved an alias and reached the menu at 30 FPS. The voice note tool recorded a sample, saved it in slot 1, listed the new entry and reopened `WAVE.DAT` from the savedata directory when playing it back. Browser output was muted during the test.

The voice tutorial rejected both synthetic pronunciations of “Hola”. A successful recognition with a real speaker remains unverified. Keep TalkMan in `6. audio-issues`.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
