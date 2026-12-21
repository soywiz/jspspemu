# Project DIVA 2nd — Free Play and mid-song restore

## Problem

The Japanese ISO (ULJM05681) needed a timed check with real note input, the PSP save list and a restart at the default 4× scale.

## Verification

- With no matching file, Load and the optional import of the previous game both reported no save data. Cancelling and creating MAIN00 worked. A fresh player session offered a single 291 KB entry, read the 286,056-byte SECURE.BIN and returned to Home.
- In Free Play I chose Romeo and Cinderella, changed Normal to Easy and started the song with Circle. A 13.301 s Chrome sample gave 398 frames, 796 vblanks and 5,000 points. The active audio channel filled 562 of 562 callbacks in a 12 s window. Letting all the prompts pass on a separate attempt led to the expected results screen with thirteen misses.
- Saved the song picker, the ready screen and the opening notes in slots 1–3. Slot 2 returned to the ready screen. After the native reload, slot 3 resumed live play. Timed Circle presses gave a new score of 1,900 in 9.551 s with 286 frames and 573 vblanks. Both gameplay runs measured 29.9 FPS with no synchronous canvas downloads. Music was audible after the restore and all 469 callbacks in a subsequent ten seconds were full.

## Outcome and limits

Moved the ISO to `perfect` for the tested route. No emulator code changed. These checks cover scoring, failure and replaying the opening section. They do not establish exact note latency, full-song completion, edit mode or DLC support.

## Screenshots

The Home screen at 4× after creating MAIN00 and after loading the same entry in a new player session. Hair and camera animation reflect the capture time.

![Before, Project DIVA 2nd Home with Rhythm Game selected](./images/2026-12-21-diva-second-rhythm/before.png)

![After, Project DIVA 2nd Home with Rhythm Game selected](./images/2026-12-21-diva-second-rhythm/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
