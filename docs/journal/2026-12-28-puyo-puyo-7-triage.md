# Verify the start of a solo match in Puyo Puyo 7

## Verification

Booted the Japanese PSP release from the local `@untested` folder on revision `6cdab00c`. The test used Chrome, WebGPU, the split-worker Wasm backend and a fresh Memory Stick origin. The game reached its title screen after confirming the fresh-profile prompt and passing the splash screens.

Started a solo Free Battle against one CPU opponent. Selected characters and settings and advanced into the live round at 4× with xBRZ textures. Moved, rotated and dropped pieces. Both boards and scores changed, and the opponent cleared a group. The browser displayed 60 FPS in eight successive gameplay samples. The sampled round produced no emulator dialog or browser error.

## Classification

Moved the ISO to `ingame` and verified the source was absent and the destination retained its 292,159,488 bytes. This check covers the initial solo round. Story progression, saved data, and ad hoc play still need coverage for `perfect`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
