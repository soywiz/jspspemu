# Audio mixer frequency and library aliases

## Change

- Restored the two firmware NIDs for selecting 44,100 or 48,000 Hz. New PCM buffers carry that rate to the audio backend and use it for guest mixer deadlines. Output2 reservations use the current mixer frequency. Explicit SRC rates continue to control their own playback.
- Linked the four shared routing NIDs under `sceAudio` to `sceAudioRouting`. Linked the three existing Vaudio NIDs under the firmware driver library. Each alias shares the original handler and reservation or settings.
- `sceAudioInit` and `sceAudioEnd` remain unresolved because both pinned references treat them as no-ops. Vaudio's buffering depth and the ME effects, including ALC, still need hardware verification. The rate change preserves the duration of already-submitted audio and applies to newly submitted buffers.

## Verification

- Four guest-stub regressions failed on missing imports before the change and passed on both backends afterward. The tests observe output rates at the player signal, guest sample counts and cross-library state.
- Build, the 765-test Node unit bundle and nine paired PSP fixtures passed. The fixtures cover PCM input, output, reservation, data length, routing, Output2 frequency, release and remaining samples, and blocking Vaudio playback.
- The reference audit leaves 798 unresolved candidates on this branch. Of the 235 entries from the recovered addition list initially absent on the branch base, 22 remain unresolved.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
