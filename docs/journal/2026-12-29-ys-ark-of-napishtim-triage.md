# Verify Ys: The Ark of Napishtim through its first combat

## Result

The European release (ULES00267) advanced from language selection and a new Normal game in Spanish through the 3D introduction and the opening PMF video. Adol could move, jump, open the equipment screen, leave the village and fight on the forest path. A sword hit and damage to Adol were observed in the first encounter.

The local ISO was moved from `@untested` to `ingame`. The destination has the same inode and 733,413,376-byte size. This pass covers the opening route. Later areas, audio quality and the game's own save menu remain unverified.

## Verification

Tested build `60608015` at 4× and with xBRZ textures in headless Chrome with the Apple WebGPU adapter. Quick Save and Quick Load restored the forest path in the first session. A fresh browser and new workers in the same isolated profile restored both the forest and village slots. Each of the two eight-second samples presented 240 frames at 29.99 FPS. The guest advanced at 100.07% of wall-clock speed in the forest and 100.03% in the village. The CPU worker reported zero JavaScript regions and zero Wasm compilation failures.

After the move, the production build loaded the disc from `ingame` and restored the village slot from the same profile. The overlay reported 20 FPS during the first sampled second after the restore and 30 FPS in each of the next three samples.

The cold boot first looked for a compressed version of the sound effect data and opened its uncompressed counterpart. The title menu also probed empty Memory Stick slots and continued into the new game. No browser exception or emulator error dialog appeared on the tested route.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
