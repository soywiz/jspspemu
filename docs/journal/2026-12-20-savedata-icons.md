# Keep the preview supplied by the game

## Problem

The Memory Stick writer accounted for ICON0.PNG in its free-space calculation but discarded the actual bytes. A load picker could never display these images for newly written saves.

## Change and investigation

[SavedataParam in PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/SavedataParam.cpp#L611-L615) writes the image supplied by the game. A snapshot of the emulator screen would capture a different image, often a system overlay. The utility now snapshots the supplied icon before asynchronous writes, leaves an existing icon alone when omitted, and returns it on a load into the requested guest buffer with the copied size. Missing artwork remains optional.

## Verification

The new round-trip test first failed with a missing ICON0.PNG. It now covers a second save without artwork and a two-byte destination with sentinel bytes. Unit tests passed (365/365), along with the player server test and the TypeScript build. All nine targeted PSP savedata integration cases passed, including loaddata, filelist and loadbroken.

## Risks

Older saves written without icons have no image to recover until the game supplies one. Animated ICON1 and audio previews are outside this change.

## Prompts

- A todo esto. Tenemos implementado selector de partida para cargar con scteenshots como en la psp?
- Eso es lo que hace ppsspp? Queremos hacer lo mismo que se haga allí

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
