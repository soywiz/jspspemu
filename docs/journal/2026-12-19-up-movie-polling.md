# Restore real-time movie playback in Disney•Pixar Up

## Problem

The Spanish version seemed frozen on a wedding photo and a save attempt timed out. A fresh boot reproduced it before any state had been loaded. The game loop alternates `sceMpegRingbufferAvailableSize` with `sceDisplayGetVcount` while waiting for the next video deadline. A sample showed over 200,000 calls to each in one second of host time, yet the guest clock advanced just 3–11% of real time. The GE was idle. AVC decoding itself took under four milliseconds per frame in the timed run.

## Change and investigation

Account for the two successful queries using PPSSPP's 2,020 and 150 guest cycle costs. The scheduler can now reach vblank and media deadlines while the player is polling. No sleep or frame skip is involved. Keep the existing packet accounting, including guest edits before playback and the slowest active stream during playback. Jpcsp also checks live ring and stream positions.

With just the timing correction the movie already advanced at normal speed, but constructing the entire ring proxy took about 307 ms per host second. Read the three required fields from a cloned stream at the caller's position. Use offsets from the struct layout and preserve support for older rings that omit GP. The same poll dropped to about 44 ms per second at roughly 120,000 calls per second.

## Verification and limits

The new regression saw zero elapsed time before the change. It checks cycle charges, an intervening packet count edit, polling through a vblank and the caller's original stream position. The build, 305 unit tests, server checks and 28 PSP display, MPEG and PMF tests passed.

The browser trace recorded 30 AVC decodes per second and 99–101% guest speed. Saved during the intro on an isolated origin, loaded it again, observed the movie advance, reached the 60 FPS title and started the first chapter. The player counter only measured WebGPU presentations, so it still displayed zero or stayed hidden on CPU-drawn movies. That needs separate verification. The cycle costs are emulator estimates and can change scheduling in other polling loops.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
