# Verify Coded Arms training and both save paths at 4×

## Scope

Revisit ULES00124 after the [movie clear](./2026-12-20-coded-arms-video-clear.md), [resident texture](./2026-12-21-coded-arms-clut16.md) and [patch cache](./2026-12-21-projected-patch-cache.md) changes. The first room alone had hidden a significant slowdown in the next room.

## Verification

- Cold boot through the opening, single-player story and new character. Checked the controls panel, crossed the grates, shot the shutters, picked up ammunition and went through the portal into training level 2. Level 1 gave 70 presentations in about 3.5 s with 210 vblanks.
- After restoring slot 3, rode the lift down, opened the door, decoded ammunition and shot the tanks. The capture from channel 3 included a shot and explosion. Reloading slot 4 without worker instrumentation restored the tanks, muzzle flash and next shot. The run stayed near 20 FPS during movement, with a 30 FPS map that responds to rotation.
- Used Guardar in the pause menu. The first empty Memory Stick entry became a 59 KB save with icon, profile 000 and training level 2 metadata. In a fresh session Cargar partida and Reanudar returned to the same room, position and ammunition count at 20 FPS.
- Moved the local image from ingame to perfect for this tested route. The map showed 66% of this level explored. Later sectors, combat with multiple enemies and multiplayer remain unverified.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
