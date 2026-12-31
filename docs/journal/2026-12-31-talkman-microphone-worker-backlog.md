# Preserve microphone samples during short worker stalls

## Problem

The browser sent one microphone block at a time to the emulator worker. The controller discarded all later blocks until that worker acknowledged the previous block. A 110 ms stall in the TalkMan worker left only 1,024 of the 5,120 samples produced during the measurement, despite the audio worklet continuing to record.

## Change

The controller keeps up to 125 ms of pending samples and sends them in order when the worker acknowledges the block in flight. If a stall exceeds the capacity, it retains the newest samples to bound the delay. The backlog clears when the microphone connects or disconnects. A chunk with a new capture token or sample rate replaces the previous backlog. The normal path still transfers the original buffer without a copy.

## Verification

- A regression test reproduces the lost samples on the prior controller. It also checks transfer order, acknowledgement, reconnect, sample-rate changes, and overflow. The build, 1,781 unit tests, and 14 isolated server tests passed after the change.
- Real audio worklet and worker tests in headless Playwright WebKit and Chromium fed 12,288 synthetic samples while the worker delayed each acknowledgement by 83 ms. Both browsers delivered 3,072 samples with the previous controller and all 12,288 samples in the original order with the new controller. Serving the fixture on loopback allowed Chromium to load the worklet. It could not start the worklet with the initial route-intercepted test origin.
- In a local TalkMan session with Wasm in WebKit, an instrumented 110 ms worker stall delivered all 6,144 samples emitted by the worklet in two messages of 1,024 and 5,120 samples. After loading a local checkpoint, the game had to renew its microphone request before the probe could connect. Holding Square after connecting showed a waveform in the speech tutorial and the game continued to read nonzero PCM at 11,025 Hz from the 48,000 Hz source.
- `audio/sceaudio/input`, `audio/sceaudio/datalen`, and `video/mpeg/basic` passed with both Wasm and the interpreter.

A synthetic tone verifies PCM transport and the game’s waveform. Speech recognition with a physical microphone and desktop Safari remain unverified. TalkMan stays in the audio-issues category.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
