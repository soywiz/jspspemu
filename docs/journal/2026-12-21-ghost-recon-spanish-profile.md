# Trace the Spanish mission label in the Ghost Recon profile

## Observation

The Memory Stick selector displayed an unexpected character in the Spanish word for mission. The saved profile still loaded correctly after restarting the game. Checked the possibility of a Shift JIS fallback in `src/format/psf.ts` and an unintended transcode in `src/hle/module/sceUtility.ts`.

## Verification

- Read the first bytes of `SAVEDATA_DETAIL` from the browser's test profile. The bytes after Misi were C3 73 6E. Strict UTF-8 rejected them, and both Shift JIS and Windows-1252 displayed the wrong letter.
- The guest description in RAM at 0x08cd8468 already contained C3 73. The localized source at 0x09e199b0 used F3 for ó. Two conversion loops in this build use a 0x7f mask at 0x088046f8 and 0x08804850. Verified both immediates directly in RAM. The second loop emits C3 and F3 & 7F, which gives 73. Its twelve-entry special character table does not include F3.
- Kept the byte-preserving save implementation. Rewriting C3 followed by ASCII could corrupt unrelated names or Japanese metadata. No runtime change or new test was appropriate.

## Limits

This explains the malformed label in this European build. The character remains visible. The exact fallback glyph on original hardware has not been checked.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
