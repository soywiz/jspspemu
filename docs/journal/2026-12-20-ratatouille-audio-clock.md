# Avoid stretching on-time audio delivered in bursts

## Problem

The Spanish Ratatouille disc uses a 256-frame effects stream and a 2,048-frame music stream. In the first room, a worker often sent 14 then 21 effects packets during successive 100 ms observations. Judging the first interval on its own selected about 0.8× speed at 30 FPS. The second interval returned to normal speed. The queue gradually filled and started dropping packets.

## Investigation and change

A diagnostic that counted eight queued packets gave false positives because the realtime queue is capped by duration. Measured actual discarded frames as the input frame count plus the change in queued frames across each synchronous enqueue. Compared [PPSSPP’s filtered buffer occupancy](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HW/StereoResampler.cpp#L250-L266) and [Jpcsp’s time-based reserve](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/sound/SoundChannel.java#L45-L58).

Keep the clock origin when a real-time stream falls behind by less than a 30 Hz frame. The prefill can absorb that jitter. Once the deficit accumulates to a frame or the observation reaches 300 ms, use the measured speed. A larger stall still engages the existing overlap path immediately after the first sample window. No extra buffering was added.

## Verification and limits

- The deterministic test first saw 0.8 instead of 1. It now covers 80 alternating intervals, a real 0.8× slowdown, recovery and a sustained 0.9× stream. The MediEvil pitch and stereo regression still passes. The build, 385 unit tests, isolated server check and 12 audio/MPEG cases passed.
- A separate Chrome profile booted from the disc and selected New Game in each build. No save slots were written. Over seconds 30–62 the first room averaged 29.97 FPS in both runs. The old clock classified 124 of 304 windows as slow. The new clock classified 0 of 306. Effects dropped 8,916 stereo frames before and zero after. Neither channel ran dry across 1,500 callbacks per channel.
- Walked to the cheese and the chef. Hearing the music alone revealed intermittent distorted notes even without drops on channel 2. That issue requires separate investigation. Movie timing and other levels are not covered by the first-room result. The game stays under audio issues.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
