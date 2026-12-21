# Test Drive Unlimited opens a zero-padded UMD unit

## Problem

The European release (ULES00637) remained black at zero FPS. The main thread repeatedly slept for 10 microseconds while waiting for the front-end sound bank. Ordinary archive files opened through disc0 and neither descriptor had an outstanding read. Following the guest request queue showed no consumer. Tracing thread creation ruled out an allocation or priority failure. The game never attempted to create its background reader.

The first asynchronous open targeted `umd0000:`. The unrecognized device returned 0x80020321 before any transfer. Trying just the unnumbered alias left the failure intact. Resolving the padded unit allowed the game to start `flBackgroundDiskIO:ServerThread` and finish the request.

## Change

The file manager tries the exact mount first, then recognizes omitted and zero-padded UMD unit numbers for the mounted drives. Immediate, normal and asynchronous opens remember the resolved device name so cached transfers retain UMD timing. [PPSSPP handles padded units in the filesystem mapper](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/FileSystems/MetaFileSystem.cpp#L264-L272) and [Jpcsp accepts numeric UMD names and sector access](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/IoFileMgrForUser.java#L922-L956). Other unit numbers and malformed suffixes remain unrecognized.

## Verification

The new cube.iso test failed on the initial open before the fix. It now asynchronously opens three aliases, seeks to sector 16, reads the ISO signature and verifies two invalid names. Build, 543 unit tests, four server checks, six UMD fixtures and io/async/async passed. A fresh Chrome launch reached the Memory Stick notice and continued into the licensing screen with Cross. Later movie playback and driving performance require separate verification.

## Screenshots

Cold launches in Chrome with both workers, JavaScript and 4× rendering. The first run stayed black for over 50 seconds. The second reached this confirmation within 17 seconds and waited for input.

![Before, Test Drive Unlimited startup and Memory Stick notice](./images/2026-12-21-test-drive-unlimited-umd/before.png)

![After, Test Drive Unlimited startup and Memory Stick notice](./images/2026-12-21-test-drive-unlimited-umd/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
