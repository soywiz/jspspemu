# Verify the TalkMan microphone in WebKit

## Problem

The browser fixture reported that WebKit delivered no microphone audio after receiving its first PCM block. In a separate replay, a synthetic media override installed on a single `MediaDevices` wrapper disappeared before the game's delayed capture request. WebKit then rejected the native request in the headless test context.

## Change

The browser fixture schedules its oscillator after a short silent interval and waits for nonzero PCM for the active capture token. TalkMan's test harness installed its synthetic media override on the prototype for the lifetime of the test page. The emulator's capture code was left as it was.

## Verification

- The existing check failed on WebKit with the delayed oscillator. The updated check passed in headless WebKit and Chromium and still verifies that closing capture stops its track.
- Restored TalkMan's Spanish Basic Conversation checkpoint in headless WebKit with Wasm and WebGPU at 4×. The game showed a green waveform while Square was held and reported 30 FPS. The worklet delivered 48,000 Hz samples and the guest audio input wrote 11,025 Hz PCM with a peak of 14,103 signed units and no clipped samples. The Wasm diagnostics reported zero compilation failures and zero JavaScript dynarec compilations.
- The 1,583 unit tests, 14 server checks and the Wasm `audio/sceaudio/input` PSP fixture passed. The server checks passed with local port binding enabled after the sandbox rejected the first bind.
- The game rejected the synthetic spoken phrase. Speech recognition with a physical microphone still needs verification, so TalkMan remains in `6. audio-issues`.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
