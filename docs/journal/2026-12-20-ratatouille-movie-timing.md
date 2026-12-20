# Keep AVC completion and movie playback on the PSP timeline

## Problem

After [the ring fix](./2026-12-20-ratatouille-mpeg-startup.md) the five opening movies played, but a busy guest thread could run over two seconds of PSP time per second of wall time. No guest idle interval occurred. On the first movie, only 175 of 240 AVC pictures reached decode before the audio stream ended.

## Investigation and change

A warm OpenH264 decoder already returned a picture synchronously. Joining it with the guest timer through a native promise forced a browser turn for every picture. Delivering it on the existing guest deadline recovered all 240 submissions but played them at about 60 FPS. Catching up only during idle could not handle a runnable background thread. Pacing on video alone let audio run ahead when the picture queue was full.

Keep native promises for opening the decoder. On subsequent pictures register the pending output and cancellation as state callbacks and complete after the original PSP delay. Refresh a 100 ms browser pacing window from both AVC and MPEG ATRAC requests. When the running CPU gets more than 8 ms ahead during playback, hold dispatch until the host catches up. The hold cannot consume guest cycles. Keep its browser timer outside saved state, cancel it on reset, and allow busy loading to run freely again after the window. Headless time remains independent. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceDisplay.cpp) also limits how far host pacing can catch up. The thresholds here reflect this emulator's scheduling and audio callbacks.

## Verification and limits

- Before the change the warm decoder had still written no picture at the guest deadline. The regression now checks the output, cancellation and an in-memory restore one microsecond before completion. A separate fake-clock test checks pacing and expiry. The build, 388 unit tests, isolated server, six persistent media cases, 35 MPEG and PSMF Player cases and a final 26-case display/MPEG run passed.
- A cold Chrome run submitted 240, 461, 149, 234 and 223 AVC pictures instead of 175, 334, 110, 171 and 163. The first movie took about eight seconds. For some clips the last one or two pictures still differ from the offline packet count. The game decides when to stop submitting.
- From seconds 16 to 27 on cold boots of the Spanish disc, the browser received 590,716 stereo frames on the movie channel and dropped 55,732 on the earlier build. With pacing, 523,842 arrived and none were dropped. There were still three short audio callbacks in that window. Timing depends on the host. This check covers the opening sequence, not every cutscene.

## Screenshots

Cold launch with no buttons, same player and screen size 28.1 seconds after focusing the display. The updated sequence reaches the fade with more decoded pictures. The frame counts and audio counters above measure the timing difference.

![Before, Ratatouille second opening movie at 28.1 seconds](./images/2026-12-20-ratatouille-movie-timing/before.png)

![After, Ratatouille second opening movie at 28.1 seconds](./images/2026-12-20-ratatouille-movie-timing/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
