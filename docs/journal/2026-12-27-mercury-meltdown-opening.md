# Verify Mercury Meltdown through the first Astro Lab stage

## Verification

The European ISO (`ULES00466`) launched in an isolated Chrome profile with the JavaScript dynarec, WebGPU at 1920 × 1088 and xBRZ texture scaling. The game reached Single Player, Astro Lab and its timed stage. Analog input tilted the board and moved the metallic blob. The pause menu accepted Restart, displayed the confirmation, and returned to the stage preview after selecting Yes. Cross advanced from the preview to the countdown and gameplay.

A short analog-input sample presented 111 frames over 3.706 seconds of wall time while the guest advanced 3.698 seconds. The restarted stage presented 210 frames in 7.006 seconds, with 7.011 seconds of guest time. The audio signal delivered 453 buffers across two channels during the second measurement, including 402 with nonzero PCM. The two samples measured roughly 30 FPS at normal guest speed. No runtime dialog appeared.

Slot 3 restored the opening countdown after driving the blob for seven seconds. After moving the ISO from `@untested` to `ingame`, a fresh launch from the destination recovered the same checkpoint at guest time 248.486 seconds and presented the stage. The first restart measurement had captured the still-open confirmation. The gameplay test used the confirmed restart and skipped the stage preview before measuring.

## Remaining coverage

Later Astro Lab stages, progression saved through the game menu and multiplayer remain unverified. This pass records compatibility and a library move.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
