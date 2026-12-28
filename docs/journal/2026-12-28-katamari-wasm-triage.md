# Verify Me & My Katamari on the dedicated Wasm backend

## Gameplay verification

Booted the European disc ULES00339 in isolated Chrome at 4× with WebGPU and the dedicated Wasm CPU backend. Started a new game, played the opening movie, advanced the King's dialogue, and entered the playable training room. Steering, forward and reverse rolling, sideways movement, turning and climbing over the platform worked. The game acknowledged the platform exercise and advanced to collecting shapes. Spheres, pyramids and other objects attached to the ball as it grew. After leaving practice, the results screen evaluated the ball at 17 cm 8 mm.

The title screen presented at 60 FPS. During 15.43 seconds of movement and pickups, the game presented 462 frames and the PSP display advanced 925 vblanks. This corresponds to 30 FPS at full emulation speed. The native Wasm block cache remained enabled and grew from 20,604 to 20,748 entries. The JavaScript region count stayed at zero.

An earlier 8.60-second transition into training included 119 calls to the Wasm block builder, taking 3.96 ms in total and at most 0.31 ms per call. The longest synchronous portion of a module flush measured 0.61 ms. These timings cover the sampled training transition. They do not measure startup compilation or later levels.

Reached Prince Island, walked to the turtle, and entered the first timed mission at 4× with xBRZ textures. A 4.21-second sequence of rolling and turning presented 126 frames over 252 PSP vblanks. The first shogi piece attached and grew the ball from 5 cm to 5 cm 1 mm. Quick load from the new local slot 4 checkpoint restored the 5 cm ball and the earlier mission state. The Wasm backend still reported zero generated JavaScript regions.

## Classification

Moved the European ISO from `@untested` to `ingame` after the playable training and first mission checks. Later levels, in-game Memory Stick saves, and multiplayer remain unverified. No emulator code change was needed for this pass.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
