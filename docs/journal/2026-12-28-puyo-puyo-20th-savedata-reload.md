# Restore profile loading in Puyo Puyo!! 20th Anniversary

## Problem

The Japanese release `NPJH50492` played a local match and wrote its profile. On the next launch it asked to create a save again, even though its profile and installed game data were still present.

The game first asks `AUTOLOAD` to read `SAVEDATA.DAT` into four bytes. JSPspEmu reported success after copying the first four bytes of the 4,096-byte payload. A trace confirmed that result `0x80110306` makes the game retry with a full-size buffer. PPSSPP's loader checks the destination capacity before copying the payload. [PPSSPP savedata loader](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/Dialog/SavedataParam.cpp#L835-L864)

## Change

Return the existing savedata data error when a payload exceeds the caller's capacity. Clear the output byte count for that request and leave the guest buffer and stored file intact. The game then retries with a 4,096-byte buffer and loads the same file.

## Verification

- The regression previously received a success result for a short buffer. It now checks that the bytes remain untouched and that a larger retry reads the whole payload. It covers plain and signed saves through the three direct load modes.
- The web build, 1,238 unit tests, 12 serving tests, and the PSP autosave, load, broken-save, and empty-filename captures passed in Wasm.
- In Chrome on the split Wasm player, the game finished its own data install to the local Memory Stick. Arle played a free battle against the CPU's Amitie with the original Puyo Puyo rules. Both boards scored and the results screen appeared. All ten gameplay samples displayed 60 FPS at 4× with xBRZ textures.
- After a browser reload on the corrected build, the existing profile opened and the game displayed its autoload completion message. The installed files remained present and dismissing the message produced no browser errors.

## Classification

Moved the 1,353,154,560-byte ISO from `@untested` to `ingame`. Story progression, unlocks, and ad hoc play still need coverage for `perfect`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
