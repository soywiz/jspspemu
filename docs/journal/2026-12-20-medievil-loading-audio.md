# Keep speech continuous while MediEvil loads Dan’s Crypt

## Problem

The Spanish narration between the two movies broke up. In Chrome, slot 3 reproduced the loading screen at 32–35 FPS. Channel 2 supplied 6,144 frames at 44.1 kHz (139 ms) roughly every 240–270 ms of host time. The 48 kHz output callback kept running every 21 ms. During the next movie the game supplied 2,048 frames every 46 ms and playback kept up.

## Investigation and change

A short queue absorbs late worker deliveries. It cannot cover a sustained deficit. With two callbacks of headroom alone, the synthetic slow stream still missed 74 of 200 blocks. Limiting the queue to eight packets also dropped half a callback of 64-frame packets before playback started.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HW/StereoResampler.cpp#L250-L266) adjusts its resampler from the buffered sample count. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/sound/SoundChannel.java#L45-L58) sizes buffers by duration. Here, lowering pitch in proportion to the slowdown would make the narrator sound much deeper.

Both player paths now send the PSP clock with the PCM. The browser estimates the rate across channels, allows two callbacks of headroom at stream start and bounds queued time. For slow playback it overlaps similar windows in both stereo channels at the same offset. A small correction from the remaining queue prevents drift. Without this correction the tone test lost 64 of 2,048 cycles. The normal-speed path bypasses the overlap search. The guest audio scheduling and the encoded media are unchanged.

## Verification

- Chrome, JavaScript CPU, separate CPU and GE workers, 2× and xBRZ. Measured channel 2 over six one-second intervals within the narration, excluding start and end. The short queue alone ran out in 131 of 281 callbacks (120,561 missing stereo frames). The final build ran out in 0 of 281. The next movie returned to normal tempo and also missed 0 of 281.
- Listened to the rendered Spanish line after restoring slot 3. The pause between sentences is present in the incoming PCM, including a full block of zeros. The words on either side played continuously.
- The synthetic 480 Hz stereo test checks pitch, channel phase and continuity. Other tests cover packet jitter, tiny buffers, a single sound, mute, stop, clock resets and recovery. Build, 383 unit tests, the isolated server check and 12 audio/MPEG integration tests passed. PSPTris rendered at 60 FPS using a main-thread CPU and a renderer worker.

## Limits

The reserve adds about 43 ms at 48 kHz on a new stream. Stretching can soften transients, and speeds below 40% can still exhaust the queue. This does not fix the game's separate GE wait or bring the crypt to full speed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> sale el sonido choppy

> entre video y video en la pantalal de carga

> MediEvil: Resurrection

> en el slot3 he guardado donde el audio se escucha mal

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
