# Recover the Moa Therma White starting grid in WipEout Pulse

## Prompts

> además de lento, el circuito sale cortrado muy de cerca

> ya sale bien, qué pasaba?

> parece que es un problema de load state o algo no?

## Problem and investigation

The straight, grandstands and several ships were missing. Disabling bounding box rejection, far clipping, fog and depth range rejection in separate diagnostic builds did not recover the road. Omitting the five camera-centered sky draws exposed the missing track. The sky used the track's depth range because its GE sublist at `0x041680c0` had been filled with zeros. An intact sublist sets the sky's depth range to 0–946, behind the track's 1001–64946.

## Change and verification

The depth extent fix in `f35433d` keeps those commands intact. Extended the regression to fetch a MAXZ command through the GE bus after the depth write. All 297 unit tests passed. Reloading from ship selection reconstructed the sublists. An older state containing zeros still reproduced the problem. A separate depth attachment only helped the black patch in that damaged state. With clean commands it added no visible improvement, so the extra allocation was dropped.

Both images show the third presentation after restoring the same clean test slot 4 at 2×, before accelerating. These are unedited canvas captures. The timing of animated lights can vary.

### Before · f976773

![The sky covers the straight, a black square obscures the upper left and ships are dark](images/2026-12-19-wipeout-pulse-grid/before.png)

### After · f35433d

![Both grandstands, the straight, the start gantry and the ships are visible](images/2026-12-19-wipeout-pulse-grid/after.png)

The fix prevents new damage. Re-entering the race is still necessary when the saved memory already lacks these commands. The starting grid remains slow.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
