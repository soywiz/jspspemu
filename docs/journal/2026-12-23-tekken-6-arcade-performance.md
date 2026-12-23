# Tekken 6 Arcade performance retest

The previous screening measured 55.7–56.9 FPS in the snowy Arcade match. With one active game in the isolated Chrome profile and a 2048 × 1088 WebGPU canvas, the build at `40e7e71b` reached 60.0 FPS at full speed over 15.5 seconds of active Arcade stage 2 against Xiaoyu in the garage. A restored state in stage 1 against Dragunov averaged 59.5 FPS at 99.3% emulated speed over 11 seconds. The fighters responded, registered hits and advanced the round timer.

The original snow state resumes after the round at 59.7 FPS. Restarting Arcade selected a different opponent and stage. Practice selected its training room. A sustained snow round therefore remains unverified. Loading and entrances showed transient dips, while both active matches stayed close to 60 FPS. Moved the image to `ingame` based on both playable matches. This retest required no emulator code changes.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
