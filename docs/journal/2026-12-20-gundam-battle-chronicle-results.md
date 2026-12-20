# Gundam Battle Chronicle campaign and post-battle synchronization

## Question

[PPSSPP's compatibility list](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L234-L245) flags ULJS00122 for crashes after battles. Its [draw synchronization implementation](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceGe.cpp#L495-L502) charges 500,000 cycles per call for this title. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceGe_user.java#L689-L726) waits on the last outstanding list for mode zero. Check the existing jspspemu scheduling before changing timing globally.

## Verification

- Ran the Japanese disc in an isolated Chrome profile with WebGPU and both workers on revision `8144afab`. Created an E.F.S.F. pilot and partner, did the movement and dash sections and returned to the map from the jump section. Backing out of training alone misses the results path.
- Selected 0079 with R. Played Twilight Islands four times in the same session with the default GMs. The first victory (A) unlocked new missions. The second (S) allowed Retry. Losing the third let the next deployment start. The fourth (A) returned to the mission selector with the S rank retained and both unlocked missions visible.
- An early transition dipped to 20 presentations in one second. A 23.04 s trace counted 1,383 vblanks and 675 presentations. Of the measured swap intervals, 30 took three vblanks and 646 took two, with one initial partial interval. During the low second the guest requested 20 swaps, issued 20 draw syncs and the GPU presented 20 images. There were zero synchronous canvas readbacks. Another combat sample recorded 300 swaps and 300 presentations over 600 vblanks in 10.01 s. The trace rules out lost presentations in that second. It cannot establish original hardware timing.

## Decision and limits

Moved the local disc from `@untested` to `ingame`. Kept the existing GE behavior. No post-battle crash reproduced, so there is no evidence for a game-specific delay. Later missions, audio fidelity and the cause of the brief three-vblank intervals still need review before a perfect rating. This is a compatibility check with no code changes.

## Gameplay checks

![Targeting an enemy during Twilight Islands](./images/2026-12-20-gundam-battle-chronicle-results/gbc-try3.png)

![Second victory with an S rank](./images/2026-12-20-gundam-battle-chronicle-results/gbc-score4.png)

![Mission selector after the fourth attempt with two new missions](./images/2026-12-20-gundam-battle-chronicle-results/gbc-mapagain.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
