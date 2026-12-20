# Use PPSSPP’s replacement fonts for flash0

## Problem

After fixing the repeated letters in Gran Turismo, I compared the embedded system fonts. All 18 PGF blobs differed from [PPSSPP’s bundled set](https://github.com/hrydgard/ppsspp/tree/cde820ca0632f70551369189e8f29146da5858c1/assets/flash0/font). The old set included Sazanami Gothic, UnDotum and Liberation. The different shapes, bearings and advances affect text drawn through sceLibFont.

## Change

Imported the 18 replacement files unchanged, with source and license information. Kept the debug font and user-supplied fonts separate. The old Sazanami spacing correction still applies to states that contain that face.

Simply swapping the files broke four unit tests and the PSP fonttest. The new Japanese font has a different internal layout, which caused the guest allocator to receive one 145844-byte request in place of nine callbacks. Kept the known firmware block sequences for jpn0 and ltn0 independent of the replacement file layout. The remaining faces keep the previous aggregate allocation. The PGF reader still uses the actual face metrics, consistent with [PPSSPP’s PGF reader](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Font/PGF.cpp#L430-L447).

## Verification and limitations

Compared the source and built PGFs byte for byte with the pinned upstream tree. Build, 444 unit tests, server test and 21 PSP font cases passed. Tests cover the Latin faces, Japanese symbols and glyph positioning, Hangul, user fonts and old state behavior. Retained the original PSP fixture and updated the separate replacement-face comparison for its 15×15 H and left bearing. The free addresses now match the hardware trace without adjustment.

Checked the same installation prompt on cold boot in Assassin’s Creed Bloodlines. The larger Japanese and Korean files increase the amount of font data loaded. Other titles may rely on particular metrics or missing characters and need visual checks.

## Screenshots

Spanish installation prompt in Assassin’s Creed Bloodlines at 2× with No selected. The first capture uses the corrected Sazanami spacing. The second uses PPSSPP’s fonts after a cold boot. The letters have heavier strokes and remain separated.

![Before, Bloodlines Spanish installation prompt with No highlighted](./images/2026-12-20-ppsspp-system-fonts/before.png)

![After, Bloodlines Spanish installation prompt with No highlighted](./images/2026-12-20-ppsspp-system-fonts/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> por cierto, puedes mirar las fuentes embebidas que tiene ppsspp y usarlas para nuestro emulador? por si fuesen diferentes. De todas formas arregla primero lo de las "n"

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
