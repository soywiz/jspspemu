# Follow The Warriors from the opening logos to the first camera tutorial

## Check

The European release (ULES00483) has a [PPSSPP workaround for movie stream discovery](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1484-L1487). Started the game in isolated Chrome at 2× and let the whole pre-title sequence run without input. Both short clips ended and the long movie returned to the profile manager. Two samples from the long movie showed 421 distinct changes in 14.01 s and 450 in 15.01 s, with no alternating pairs. A 5.2-second audio sample had 112 non-silent blocks, covering 5.201 seconds. Sampling cannot rule out every audio sync error. The 35 selected PSP MPEG and PSMF cases and six standalone media state tests passed.

## Gameplay and remaining issue

Created an in-game profile on the empty test stick, chose the middle difficulty with subtitles, then Story and one player. Skipped the later story scene with Start. Walked Rembrandt to the yellow marker and held L while turning the camera. The first walk presented 153 frames in 5.101 s. A camera sweep reached 136 in 5.119 s. Stopping with the Bumper Bash fence behind Rembrandt gave just 69 frames in 5.150 s (13.4 FPS). The game belongs in the slow group.

The fallback to CPU pixels looked like a possible culprit. The slow view made zero canvas readbacks, with one full attachment copy per frame. The emulation worker spent 1,584 of 2,015 samples waiting. The graphics worker spent 156 of 2,056 in writeBuffer, 130 in cachedTexture and 120 in clipPrimitives. Its counters at the fence showed 1,388 texture checks and 18,210,436 upload bytes. Check repeated vertex uploads and texture validation in this scene next. No rendering, timing or decoder change was made during this check.

## Gameplay checks

![The opening movie with Spanish subtitles](./images/2026-12-20-warriors-opening-and-tutorial/warriors-wait2.png)

![The first movement prompt in Coney Island](./images/2026-12-20-warriors-opening-and-tutorial/warriors-storyskip.png)

![The slow camera direction at the Bumper Bash fence](./images/2026-12-20-warriors-opening-and-tutorial/warriors-camslow.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
