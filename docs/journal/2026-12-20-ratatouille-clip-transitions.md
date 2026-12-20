# Restore audio headroom between consecutive movies

## Problem

After [pacing the PSP movie loop](./2026-12-20-ratatouille-movie-timing.md), the Spanish Ratatouille disc still had brief audible gaps early in its second opening movie. Its audio channel stayed reserved. A roughly 150 ms interval between packets had emptied the queue, but the browser required a quarter second of silence before buffering the next sound. A late packet could cut a few milliseconds off a callback even after several seconds of steady playback.

## Change

Rebuild the existing two-callback reserve when a realtime packet spans at least one callback and the channel has already run empty for two callbacks. Keep the longer reset threshold for small sound effects. Starting every packet with an empty queue is normal for short effects, so re-priming them would add latency. Neither guest audio deadlines nor decoder gain changed.

## Verification and limits

- A synthetic 107 ms gap on a reused channel previously produced a silent block between the first two packets. The new clip plays through the same one-callback delay. A 256-frame effect after the same gap plays immediately. The build, 390 unit tests including the slow speech test, isolated server check and 12 audio/MPEG cases passed.
- Compared cold launches using the same profile. During seconds 17–30, the second clip had three short callbacks totalling 237 missing stereo frames before and zero after across 609 callbacks each. Neither run overflowed. Listening to a capture in callback order confirmed the opening effects. The counter also records empty callbacks when the source stops between movies. Those gaps are excluded.
- During 52 seconds of the New Game cinematic the presentation rate averaged 29.88 FPS. Neither channel ran dry or dropped samples across 2,438 callbacks per channel. A restarted long stream can incur about 43 ms of buffering at 48 kHz. Other levels and devices remain unverified.
- Started a new game without writing any save slots. Verified player movement in the first room. Across a separate 32-second gameplay window, both channels delivered 1,500 callbacks at 29.97 FPS with zero short callbacks and zero discarded frames. Moved the disc from `6. audio-issues` to `ingame`.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
