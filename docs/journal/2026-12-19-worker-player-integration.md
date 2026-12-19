# Run the CPU and GE workers from the browser player

## Context

The GE worker already interpreted lists from shared guest RAM, and the Tekken benchmark reached 59.5 FPS on average. The benchmark launched the workers through a separate harness. The regular browser player still owned the guest CPU on its UI thread.

## Change

Added the split-worker controller to the isolated browser player. Run `npm run serve:isolated` and open the printed URL with `?ge=lists`. The CPU worker runs the emulator and sends GE operations through a dedicated message port. The browser continues to own input, audio output, the developer panel, and system dialogs. The player pauses guest scheduling at a save boundary and synchronizes the GE registers, resident VRAM, and display frame before encoding the state. Loading a state restores the local GE graph and hands interpretation back to the worker at an idle boundary.

Program replacement now stops guest scheduling and resets the remote GE before clearing shared RAM. Closing a GE instance discards its pending lists so a scheduled decode from the old program cannot access the new program's RAM.

## Verification

- The bundled Sprite Sample displayed at 60 FPS. Saved and reloaded slot 1 through the regular player, then verified the scene rendered.
- The European Tekken Dark Resurrection ISO started in the regular player. Loaded the existing Arcade fight from slot 4, verified its HUD and textures, played with keyboard input, and saved and restored a second slot. The developer panel reported the 2× render scale that was used for the measurements.
- The first 16-second sample after a cold restore averaged 56.12 FPS (898 frames). A repeat with warm caches averaged 59.99 FPS (960 frames). A fresh tab with eight seconds of warmup averaged 59.87 FPS (958 frames). All samples used the JavaScript dynarec with separate CPU and GE workers.
- The build passed, along with all 249 unit tests and six focused PSP autotests for GE callbacks, list state, line rendering, VBlank, thread scheduling, and executable replacement. The unit regressions cover shared input, snapshot retries, display restoration order, and draining graphics before replacing a program.

## Remaining work

The worker snapshot protocol can save at an idle GE boundary. A guest that holds a display list stalled throughout the save window still needs a portable snapshot of the active remote list and its waits. Compatibility with older saves from the direct-memory Wasm backend remains unverified in split-worker mode.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
