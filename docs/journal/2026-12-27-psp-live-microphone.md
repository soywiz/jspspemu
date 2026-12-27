# Browser microphone capture for PSP games

## Problem

TalkMan reached the microphone test after the extended audio input initialization fix. Its guest reads still returned silence even with a browser microphone available.

## Change

The player offers a microphone control when the PSP game requests audio input. A user gesture starts mono capture through `getUserMedia` and an AudioWorklet. The emulator resamples to the guest frequency and delivers signed 16-bit samples at the existing PSP capture deadline. The live stream and its bounded buffer are outside save states. The player releases the track when the page is hidden, when the player returns to the launcher, and when the session closes.

![TalkMan microphone instructions without a browser microphone control](images/2026-12-27-psp-live-microphone/before.png)

![TalkMan microphone instructions with a browser microphone control](images/2026-12-27-psp-live-microphone/after.png)

The comparison shows the same microphone instruction in the English release at 4×. The microphone control appears in the toolbar on the right of the after capture. The viewport and animation phase differ.

## Verification

- Chromium requested the synthetic source only after the control was pressed. TalkMan read 7,040 samples at 11,025 Hz, including signed PCM peaks of −11,468 and +11,468. The first browser run used a half-second ring, which was shorter than the game's roughly 640 ms request. A regression test covers the full window with the one-second ring.
- The page visibility event ended the synthetic track and cleared the worker queue. The original source stayed off until the microphone control was pressed. Lights Sample started and drew frames with the microphone control hidden. A Cube PBP URL failed because the bundled Cube sample uses other file formats.
- The build passed along with 683 unit tests and 12 local server tests. The audio test checks timing, resampling, a complete TalkMan-sized read, and rejection of stale samples after disconnect. The offline bundle test includes the worklet.

## Remaining compatibility

TalkMan also calls `sceUsbAccGetAuthStat` during the voice test. The browser test reached the unresolved-import notice and verified PCM delivery. Speech recognition and physical PSP behavior remain unverified. Keep the title in `6. audio-issues`.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
