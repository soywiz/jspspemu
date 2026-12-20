# Release temporary font allocations before a Gran Turismo race

## Problem

Gran Turismo (Europe v2.00) kept presenting the GT logo at 60 FPS after confirming a single race. Thread PDI:00000021 retried a 0x6a0000-byte allocation about every two milliseconds. The game had 10,565,460 bytes free, but the largest aligned range was only 4,963,072 bytes.

## Investigation

The same stall occurred in English and Spanish and on a fresh boot. Tracing get-pointer and free calls showed no failures. A temporary 64 MiB experiment reached the grid. The game does not request expanded memory, so the final change keeps the 32 MiB configuration.

A 6 KiB guest block at 0x09602500 held font scratch data between two large free ranges. Disabling the glyph image cache alone left a character-info allocation in the same block. The title imported sceFontFlush, which had no native implementation. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceFont.cpp#L1638-L1649) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceFont.java#L1386-L1392) release the character-info bitmap on this call. Our renderer also allocates the most recent on-demand glyph and its bitmap through the guest allocator.

## Change

Implement NID 0x02D7F94B. Drop the cached glyph buffers for the selected font and the shared library bitmap before invoking the guest free callbacks. Preserve the font tables, open references and existing close behavior. This works independently of the title, language and memory addresses.

## Verification and risks

- The regression initially failed with a missing function. It covers invalid handles, cleared references during callbacks, repeated flush and subsequent close. The build, 456 unit tests, both server checks and 21 PSP font cases passed.
- A cold boot in Chrome at 4× with 32 MiB reached the grid within the 10.8-second capture window. The trace showed 40 flush calls and both library bitmaps released. Saved slot 5 at the grid and started the race. The pre-race camera ran at about 7 FPS, so performance needs separate work.
- Older states may contain unresolved imports or allocations from before the change. Cold launch and the in-game save were used here.

## Screenshots

Same Spanish single race, Pontiac Vibe GT on Apricot Hill, captured after confirming OK at 4×. The original run stayed on the logo. The fixed run progressed to the grid.

![Before, Gran Turismo after confirming the Apricot Hill race](./images/2026-12-20-gran-turismo-font-flush/before.png)

![After, Gran Turismo after confirming the Apricot Hill race](./images/2026-12-20-gran-turismo-font-flush/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al intentar entrar en una carrrera lleva más de 1 minuto así y no avanza

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
