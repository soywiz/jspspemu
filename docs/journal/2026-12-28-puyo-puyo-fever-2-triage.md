# Verify the first Puyo Puyo Fever 2 duel and profile reload

## Reproduction

Booted the local Japanese release, `ULJM05058`, on revision `6cdab00c`. The browser test used Chrome, WebGPU, the split-worker Wasm backend, 4× rendering, and xBRZ textures. Its isolated Memory Stick initially had no profile for this title.

The first Start attempts returned to the title animation. A timed input replay reached the New Game and Continue selector and then the introduction. PPSSPP's software renderer showed the same selector and story scene. The boot trace in Chrome recorded zero compiled JavaScript regions. The test did not require a change to the emulator.

## Results

- Named a new profile, chose File 1, and received the game's save-completed message.
- Entered Primp Magic School from the town map, chose Raffina, and completed the first story duel against Amitie. Moving, rotating, and dropping pieces advanced both boards and the game displayed the round result. The FPS readout showed 59–60 during the duel, with brief drops on scene transitions. The match sample had no emulator dialogs or browser errors.
- Reloaded the browser player on the same origin. The Memory Stick still contained `ULJM050580000/PUYOSYS.DAT` and its metadata. Selected Continue, chose File 1, confirmed the load, and returned to Primp Town Hall.

## Classification

Moved the ISO to `ingame`. The source was absent and the destination retained 219,348,992 bytes. Later chapters and ad hoc play still need coverage for `perfect`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
