# Verify the opening battle in Half-Minute Hero

## Result

The European release (`ULES01359`) reached Hero 30 from a new Normal game. The hero left the castle, moved across the world map, triggered the first battle and returned to the map after winning. The battle reduced health from 50 to 43 and awarded four experience points and 25 gold. The pause menu reflected the new gold balance.

## Verification

- Tested build `4cfbe6fd` using Wasm at 4× in headless Chrome with the Apple WebGPU adapter. The overlay reported 60 FPS in the sampled gameplay and pause screens. The opening route showed no emulator error dialogs.
- After the battle, Quick Save wrote slot 1. Moving and then pressing Quick Load restored the original position, 43 HP and 125 gold.
- Moved the 222,461,952-byte ISO from `@untested` to `ingame`. This check covered the first battle and the emulator save state. The remaining modes, native Save and Load, multiplayer and audible output need separate checks.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
