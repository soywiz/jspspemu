# Preserve original savedata text bytes

## Problem

The European Bomberman disc passed a Shift JIS detail string with its initial Sizes request. The UTF-8 conversion logged a URIError and treated the bytes as Latin characters. When saved they became different UTF-8 bytes. The message about 384 KB was the game's no-data prompt. The request completed with the expected 0x801103c7 and New Game was already selected.

## Investigation and change

[PPSSPP copies the fixed-size text fields into the SFO](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/SavedataParam.cpp#L520-L524). Keep the original NUL-terminated bytes in the HLE parameters and through PSF metadata updates. Decode UTF-8 for display and try Shift JIS only on invalid UTF-8. If neither works the byte string is still available. Nothing changes in the game's file selection.

## Verification

- A mixed UTF-8 and Shift JIS regression first returned mojibake in the detail field. It now verifies the display text and original bytes before and after a metadata update.
- Build, 374/374 unit tests, server check and 11/11 PSP savedata fixtures passed. Booting with empty storage no longer produces a browser exception and the no-data prompt still appears.
- Reached the first stage selection. Other non-UTF-8 encodings could be misidentified for display. This change does not establish that the game's graphics are correct.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
