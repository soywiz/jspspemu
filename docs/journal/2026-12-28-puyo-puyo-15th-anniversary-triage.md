# Verify a Puyo Puyo! 15th Anniversary free battle at 4×

## Verification

Booted the local Japan/Asia release in Chrome with WebGPU on revision `6cdab00c`, using 4× rendering and xBRZ textures. Accepted the game's new-data prompt, then entered the solo Free Battle menu and selected one CPU opponent. The match used the default rules and medium difficulty, with Amitie facing Arle.

Moving, rotating, and dropping pieces advanced the player's board. Both boards scored and the game displayed the CPU victory result. The nine FPS readings during gameplay all showed 60 FPS. The round produced no browser errors or emulator dialogs and required no emulator change.

## Classification

Moved the 256,409,600-byte ISO from `@untested` to `ingame`. Profile reload, story progression, and ad hoc play still need coverage for `perfect`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
