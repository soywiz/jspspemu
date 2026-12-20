# Show decoded movies between GE subtitle draws

## Problem

The opening movie in God of War: Chains of Olympus intermittently flickered between two old images and then jumped forward. Chrome reached the Attica tutorial, so reaching gameplay alone missed the fault.

## Investigation

After starting a new game with the default difficulty, the decoder produced 1,794 pictures in about 60 seconds. The game alternated 32-bit display buffers at `0x04000000` and `0x0408c000` with a 512-pixel pitch. Hashes of the decoded pictures kept changing. The GE still considered both old color surfaces valid whenever the game stopped drawing subtitles. In one 7.8-second stretch the visible canvas alternated between two images for 236 changes. The next subtitle caused a fresh upload.

A direct byte view resolved pending reads but bypassed the VRAM write tracking sent to the GE. The existing texture invalidation signal was insufficient for scanout. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceMpeg.cpp#L1183-L1187) reports the formatted write to the GPU after producing an AVC picture. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpegbase.java#L345-L353) marks the output as video to avoid reusing cached pixels.

## Change

Both `sceMpeg` and `scePsmfPlayer` now publish each visible VRAM row through the existing tracked memory writer. This leaves padding untouched, handles mapped VRAM aliases and lets the display use the decoded pixels when there is no GE overlay. Main RAM keeps the direct conversion path. The decoder, clock and display cadence are unchanged.

## Verification and limits

- The new regression failed on the original code because the first decoded row had no CPU write range. It exercises alternating pages, an uncached alias, padding, a missing picture and 16-bit output.
- Chrome with both workers at 2× recorded 1,794 tracked pictures after the fix, up from zero. Sampling the visible canvas each animation frame, excluding the bottom subtitle region and collapsing identical consecutive samples, found no runs of five or more alternating images. The 7.8-second gap now showed 234 distinct samples. The last ten seconds showed 289. The game reached the first Attica fight and its attack prompt.
- Repeated the intro on the ordinary build with subtitles switched off using Square. Chrome reported 30 FPS and the 57-second stretch without an overlay had 1,513 distinct sampled images with no alternating run. Static frames and fades can legitimately repeat.
- The build, 406 unit tests, isolated-server test, six media state tests and 48 PSP display, MPEG and PSMF Player tests passed. Other movies and hardware configurations were not exhaustively replayed. Row-level write tracking adds work for direct-to-VRAM pictures.

## Screenshots

Same European release, Spanish text, default difficulty and 2× render scale. Both captures were requested after decoded picture 1,151, about 38 seconds into the movie. Screenshot latency can shift playback by a few pictures. Before the fix a capture at picture 1,001 was byte-identical to the one at 1,151. After the fix the camera has pulled back and the expired subtitle is gone.

![Before, a stale close-up and an expired subtitle on the ship](./images/2026-12-20-god-of-war-video-vram/before.png)

![After, the opening movie advances to the wider view of the deck](./images/2026-12-20-god-of-war-video-vram/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> en god of war el vídeo del principio se queda como colgado a veces. Tras unos segundos se queda el vídeo como entre dos frames parpadeando y luego el vídeo se recupera

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
