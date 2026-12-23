# Earth Saver Plus tutorial font selection

## Problem

The English instructions in Normal Stage 01 extended past the right edge and overlapped the timer. The English paragraph follows fixed line breaks in the game data. In PPSSPP Web the same paragraph fits inside the panel, so the clipping was reproducible in JSPspEmu.

## Change

Trace data from `sceFontFindOptimumFont` showed a request for an 8-point Latin serif face with style 103. None of the internal Latin faces has that style. JSPspEmu returned index 0, the larger Japanese face. Forcing the language library's final Latin face after the syscall matched the expected layout before any source changes.

Optimum lookup now retries with the requested language alone when the other criteria eliminate all candidates. For the request in this game that selects index 16 (the bundled `ltn15.pgf`). Strict `sceFontFindFont` still reports no match. The change follows the fallback behavior in [PPSSPP ee224a78](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceFont.cpp). [Jpcsp 00ac4d6d](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceFont.java) also relaxes the query, with a different progression through the optional fields.

## Verification

- The regression reproduced index 0 in place of 16 on the previous build. It verifies the language fallback, preservation of a matching Latin face, unknown-language fallback and strict lookup.
- Production build, all 660 unit cases, 12 player and serving checks, and all 21 enabled PSP font autotests passed.
- Compared Normal Stage 01 in Chrome with WebGPU at 4× and the same Japanese PSN image. On each build, I confirmed Stage 01 from a state taken at Stage Select and captured the canvas 840 vblanks after restoring the state. The ship is slightly further along its tutorial animation in the second capture. The panel and timer are in the same scene.
- The native PPSSPP app launched, but the native control surface was unavailable. The loopback copy of PPSSPP Web provided the reference with the same local game image and external browser requests blocked. Its bundled face renders differently from the fixed JSPspEmu build, with the paragraph contained in both.
- Gameplay ran at 60 FPS in two 4× samples of 7.5 and 10 seconds, with movement and a successful state restore. Moved the image from `4. visual-artifacts` to `ingame`. Later stages and their audio are still unverified.

![Before, the English lines extend past the right edge and overlap the timer](images/2026-12-23-earth-saver-font-language-fallback/before.png)

![After, the English paragraph and timer fit inside the tutorial panel](images/2026-12-23-earth-saver-font-language-fallback/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
