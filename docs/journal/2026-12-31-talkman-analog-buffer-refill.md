# Preserve analog microphone PCM across a queue underrun

## Reproduction

Restored the European TalkMan Spanish microphone tutorial checkpoint in headless WebKit and Chromium with Wasm. Held Square continuously for 123 guest vblanks across the moment when the player connected to the simulated microphone and while one of two Spanish voices said “Hola.” The earlier probe paused between connecting and speaking, and released Square in a separate guest step. That sequence reached the rejection screen. The continuous test reached `GOOD!` in all 12 published-build attempts across two launches per browser. The same Square sequence with silent input reached `BAD!` in both browsers.

The recorded guest samples still showed an independent fault. The queue could empty within the spoken word, after which the next 48 kHz browser block was consumed as soon as it arrived. Individual segments lined up with the source by different offsets. This left discontinuities in the 11,025 Hz PCM even on attempts that passed the tutorial.

## Change

After the analog input path runs out of PCM, wait until the queue contains 45 ms of source audio, about two AudioWorklet blocks, before consuming the next burst. The PSP continues to publish silence and advance its DMA sample count while the queue refills. Reads that keep up with the live stream begin immediately. Disconnects and sample rate changes reset the refill state. The USB and camera microphone paths retain their existing conversion and delivery behavior.

A scratch comparison that also buffered at the start of every idle capture gave a clean signal. Refilling only after an underrun gave the same continuity in the browser replays without delaying normal capture starts.

## Verification

- The regression emulates 48 kHz browser packets feeding an 11,025 Hz PSP request. It first failed when the game consumed a small packet before the queue recovered. It now verifies that the guest DMA count advances during the silence, and that the first packet is still present in order when capture resumes.
- Captured the actual guest PCM during the tutorial. The best aligned, normalized waveform comparison over the spoken part was 0.507–0.999 in the published runs and 0.996–1.000 in the six packaged candidate runs. All six candidate attempts reached `GOOD!`. The source was synthetic, and the measurements and captures remained local. All six candidate runs used Wasm without JavaScript dynarec compilations or Wasm failures.
- Continued one successful WebKit run, saved a new profile and reached the main menu. Saved a local checkpoint at guest vblank 6,634 for further conversation tests.
- The build, 1,819 unit tests, 15 serving checks and the PSP `audio/sceaudio/input`, `audio/sceaudio/datalen` and `video/mpeg/basic` captures with both Wasm and the interpreter passed. The serving suite used loopback access after the default sandbox refused the local test ports.
- The browser tests establish tutorial recognition with synthetic speech. Recognition with a physical microphone and Safari on a physical iPhone still needs verification.

## Execution metadata

- Date: 2026-12-31
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
