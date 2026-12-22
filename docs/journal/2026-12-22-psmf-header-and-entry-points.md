# Implement PSMF metadata, track selection and seek queries

## Problem

The inventory found 23 scePsmf imports with handlers in both references and no local module. scePsmfPlayer could play a PMF, but games that inspect its header themselves could not query it.

## Change

The [new module](../../src/hle/module/scePsmf.ts) reads the same [ordered stream descriptors](../../src/format/psmf.ts) as the player, with video dimensions, private audio and data channels, and big-endian timestamps. Each guest descriptor carries its own selection. The module reads the caller's header in guest memory without keeping a separate host decoder or a global current track. Lookup checks entry counts and offsets before reading packed ten-byte records.

## Reference decisions

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/scePsmf.cpp#L778-L1135) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/scePsmf.java#L599-L929) disagree on the descriptor layout, version representation, some error codes and entry offsets. We follow PPSSPP's 32-byte layout, raw version and sector offsets. Jpcsp converts to a decimal version and byte offsets. We follow Jpcsp for distinguishing private data tracks and choosing the entry map of the selected video. These differences, the lifetime of the backing header and behavior after selecting audio in a multi-video file need hardware comparison.

## Verification

All five new [import tests](../../test/hle/psmfTest.ts) failed on the missing module before the change. They invoke all 23 NIDs on the four-track PSP test PMF, altered track metadata and a constructed seek table. Cases cover descriptor copies, malformed counts, invalid addresses, output boundaries and timestamps before, at and between entries. The reference report now has zero missing candidates in scePsmf. Build, 599 unit tests, 11 server checks and 38 video fixtures passed. The video fixtures exercise the shared parser and player. Only the new import tests directly cover all 23 exports.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
