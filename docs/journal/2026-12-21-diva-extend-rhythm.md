# Project DIVA extend — loading and playing a song from CHD

## Problem

The NewStyle English patch (Diva Fan Project v2.0 Rev2, NPJH50465) had a boot check. The next step was to run timed gameplay, check native import from the previous ISO and exercise both old and newly written emulator states.

## Verification

- New Game showed a single 291 KB Project DIVA 2nd entry. The player read ULJM05681MAIN00 and continued through installation settings. Disabled the optional data installation so the game used the CHD. The home screen awarded a title with 10,000 points shown.
- On a fresh launch, Load showed the separate 290 KB extend entry. It read the 285,080-byte NPJH50465MAIN00/SECURE.BIN and returned to the same Home prompt.
- Free Play → Cat Ears Switch (Nekomimi Switch) → Easy. The first 12.141 s at 4× in Chrome presented 364 frames with 728 vblanks. The active music channel filled 750 of 750 audio blocks over 16 seconds before a save. Saving interrupted audio, investigated separately in [single capture](2026-12-21-save-single-capture.md) and [sparse page runs](2026-12-21-save-sparse-runs.md).
- Slot 2 resumed the song in a new player session with audible vocals, 261 frames in 8.701 seconds and 468 full callbacks in ten seconds. Slot 4 from the revised encoder reached an eleven-note combo, 303 frames in 10.101 seconds, 606 vblanks and 422 full audio callbacks in nine seconds.
- Repeated Circle at 160 BPM. The first attempt failed and the same input selected Retry. Over 149.001 s including the retry, Chrome presented 4,449 frames at 4× (29.86 FPS) with 8,916 vblanks and zero synchronous canvas downloads. The second run reached the end of the chart. The result was CHEAP, 185 notes, 79 max combo, 98 Cool and 26 Fine. Returning to the song picker showed 79,750 high score and 10,300 DIVA points. A new player session using only native Load recovered both numbers.

## Outcome and limits

Moved the CHD to `perfect` for the tested route. In a separate trailing 150 s audio sample, 7,026 callbacks on channel 1 were full, three partial and three empty. Brief audio gaps remain possible. Timing controlled via host keypresses cannot establish exact input latency. Higher difficulties, optional installation, edits and other tracks remain untested.

## Screenshots

The Easy record after the play session and after loading the native system data in new workers. Idle animation and the scrolling footer were sampled at different times.

![Before, Cat Ears Switch with the saved 79,750 high score](./images/2026-12-21-diva-extend-rhythm/before.png)

![After, Cat Ears Switch with the saved 79,750 high score](./images/2026-12-21-diva-extend-rhythm/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> quiero que soportes abrir archivos chd y consigas que arranque Hatsune Miku - Project Diva Extend (Japan) (T-En by Diva Fan Project v2.0 Rev2) (NewStyle).chd

> no quiero usar libchd, sino que implementes el formato directamente en el emulador, si hace falta incluye para descomprimir zstd

> debe ser similar a cso

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
