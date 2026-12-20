# Additional PSP compatibility checks

## Selection and limits

The [first set of 15 candidates](./2026-12-20-ppsspp-test-candidates.md) is now present in the local library. Checked 64 image filenames across the compatibility directories and excluded those titles. The next 15 exercise specific features listed in PPSSPP's compatibility settings. Concentrating entirely on graphical glitches would miss media, input, storage and network behavior. The first five cover five distinct failure modes that are visible early.

These are proposed checks based on past compatibility issues. None of the following games has been tested here yet. The links point to the reference settings. A successful test in one scene would still leave the rest of the game unverified.

## Suggested order

- [Silent Hill: Origins](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2491-L2501) — Sweep the flashlight over elevator doors and look for flicker or old shadows.
- [Gran Turismo](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2297-L2306) — Watch roadside objects at the left and right edges during a turn.
- [Coded Arms](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2329-L2332) — Look down through a glowing floor grate while walking.
- [Cars: Race-O-Rama](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2308-L2325) — Drive from shadow into sunlight and compare the outlines at 1× and 2×.
- [Gods Eater Burst](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1289-L1312) — Start a new game and watch the transitions into and out of the first movies.
- [Ratchet & Clank: Size Matters](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1442-L1451) — Fire next to a wall and check how smoke intersects it.
- [Daxter](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1872-L1879) — Compare stick movement in the four cardinal directions with the camera fixed.
- [Monster Hunter Freedom Unite](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2025-L2043) — Use an isolated profile, compare a normal save with a state restored during a mission.
- [Colin McRae: DiRT 2](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1230-L1246) — Check reflections as lighting and camera angles change.
- [MX vs. ATV Reflex](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1338-L1341) — Look for thin seams on slopes as the camera moves.
- [echochrome](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1325-L1336) — Rotate the first level and inspect line joins and thickness.
- [Gitaroo Man Lives!](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1350-L1355) — Check the circles on the title screen, then test rhythm input.
- [MotoGP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1207-L1211) — Check the initial free-space query and create a fresh profile on an empty test stick.
- [Tom Clancy’s Ghost Recon Predator](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2076-L2079) — Accept and cancel system dialogs and check that play resumes.
- [Soulcalibur: Broken Destiny](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2385-L2391) — Connect a second player locally, disconnect and return to matchmaking.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> hay más juegos que conviene testear; hazme una lista?

> dime lista como una lista de bullet points

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
