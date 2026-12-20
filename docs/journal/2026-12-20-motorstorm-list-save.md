# Save to the Memory Stick slot the game selected

## Problem

After creating a MotorStorm: Arctic Edge profile, the next cold boot showed an empty Load dialog. The test stick held a valid payload, SFO and icon under `UCES01250`. Both ListSave and ListLoad supplied the same ordered names `0000` to `0004`, with an empty current name. The old writer treated ListSave as an ordinary direct save and ignored the list. Widening the load search would expose unrelated data.

## Change

Share list parsing and focus handling with ListLoad. ListSave offers free destinations in guest order and previews existing data. The selected suffix is used for the directory, metadata and successful return to guest memory. An occupied slot gets a separate overwrite prompt with No selected by default. Declining returns to the list. The overlay uses the game button assignment and localized labels. The existing save routine performs the write. Headless runs select an available slot and cancel if all are occupied.

[PPSSPP shows the save list and confirms occupied slots](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/PSPSaveDialog.cpp#L703-L724). [Jpcsp passes the selected save name back to the game](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java#L1367-L1404).

## Verification and limits

- Before the fix, two new tests saw an immediate asynchronous write in place of a pending picker. Both now pass, covering the selected name and payload, first-empty focus, refusal and cancellation. A headless regression also covers full lists and an invalid path. Build, 427 unit tests, server isolation and 19 PSP savedata tests passed.
- In a separate Chrome test profile, chose New and the fourth empty destination using the directional keys. The game created `UCES012500003`, showed the actual icon and profile metadata and reached the menu. On two cold boots, Load selected that profile and returned to the main menu.
- Old unsuffixed directories are left intact. No automatic migration or broadening of the game's eligible names. Blank entries use a generic plus marker instead of optional game-specific new-data art. Real overwrite acceptance was not exercised on disk.
- With this profile and the new build at 2×, reached the first Festival race and presented 186 frames in 6.25 seconds while accelerating. Eight more in-race scale changes during pending draws succeeded. An earlier run that repeatedly changed scale in the menu and around loading kept swapping pages without submitting new draws. The exact trigger remains unconfirmed. Keep this title under review.

## Screenshots

Spanish profile manager, same game and Chrome test stick at 2×. Choose New and create the default player, restart, then choose Load. The previous unsuffixed save is invisible. The numbered destination appears with its own icon, name and date.

![Before, MotorStorm Memory Stick load list after creating a new profile](./images/2026-12-20-motorstorm-list-save/before.png)

![After, MotorStorm Memory Stick load list after creating a new profile](./images/2026-12-20-motorstorm-list-save/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
