# Restore ATRAC3+ tonal audio in the opening of Ghost of Sparta

## Problem

The Spanish New Game cinematic played at 30 FPS with almost no audio. The player received packets on the movie channel. Web Audio had been unlocked and menu music worked. MPEG selected stream four of five, its access units contained data and the decoder consumed 744 bytes and produced 8,192 bytes per call. Despite these successful returns, the PCM was almost entirely zero.

## Diagnosis and fix

Replaying the disc's R6_INTRO.PMF through the PSMF reader and decoder outside the browser reproduced the silence. The second compressed frame already had non-finite samples in the time buffer, despite finite residuals and transform output. The tone generator masked the frequency increment alone. An initial negative phase or a step beyond the 2,048-entry sine table read undefined. This contaminated the synthesis history before conversion to integers.

Wrap the complete initial phase and every phase sum to 11 bits. Convert the inclusive stop group to its end sample before trimming the overlap. Both [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/ext/at3_standalone/atrac3plusdsp.cpp#L176-L206) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/media/codec/atrac3plus/Atrac3plusDsp.java#L486-L535) use those expressions. No changes to the mixer or language selection.

## Verification

- Two synthetic tests failed first. One compares every sample to an analytic windowed sine traversing the table repeatedly. The other checks the four-sample fade of a tone in the overlapping region.
- Before the change 2,266 of 2,268 Spanish frames contained non-finite values. After the change all 11,340 frames across five language tracks decoded with finite output and each track had 2,266 frames with positive samples. The test read the local ISO without adding game data to the repository.
- Decoding the same 9,289,728 Spanish PCM samples independently with FFmpeg gave a normalized correlation of 0.99999996. Output magnitude differs by roughly 3.1%. The existing IPQF gain follows Jpcsp. Changing global gain would affect other audio, so that remains separate from this fix.
- In Chrome with both workers, the captured game channel contained Spanish dialogue and effects. Monitoring both output channels after Web Audio processing also confirmed playback. The movie output was active from 41 to 146 seconds after page load. Gameplay resumed on the ship.
- Build, 451 unit tests, server check, 55 PSP MPEG, PSMF player and ATRAC cases, and six persistent media checks passed. Other movies and snapshots that already contain invalid synthesis history remain untested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> puede ser que en el ghost of sparta el video del inicio no tenga sonido?

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
