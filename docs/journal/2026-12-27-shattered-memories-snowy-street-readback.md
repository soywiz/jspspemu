# Measure framebuffer reads on the first snowy street

## Verification

Started the European release of Silent Hill Shattered Memories from a fresh local profile in isolated Chrome. Created the in-game profile, completed the first examination and reached the snowy street with the analogue stick controlling Harry. Saved slot 3 in the doctor's office and slot 1 on the first playable street. Both saves are in the isolated browser profile.

The doctor's office presented 479 frames in 8.00 seconds at 4× and ran at 99.9% guest speed. Alternating street runs from slot 1 at 4×, 1×, 2× and 4× yielded 48.3, 50.4, 50.4 and 48.1 FPS. The 4× guest clock advanced at about 80%. Resolution accounts for only part of the slowdown in this scene.

## Investigation

On the street, each displayed image triggered one synchronous canvas download from the RGB565 color write at `0x04170000` with a 1024-pixel pitch. The captured snapshot did not include depth. Two 10-second observations attributed 1.22 and 4.02 seconds to the canvas read, so its wall time varied with earlier work in the GPU queue.

A prototype staged the same immutable color plane in the existing command encoder and let the GE worker await the GPU buffer map before running the next list commands. In two six-second runs it replaced 288–292 synchronous canvas calls with 293–295 asynchronous maps. The 4× controls reached 47.8 and 48.5 FPS, and the mapped runs reached 48.7 and 49.1 FPS. The maps still took 1.26–1.28 seconds of wall time across their respective windows. The small gain did not justify adding a second readback path to production. The prototype was removed and the game remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
