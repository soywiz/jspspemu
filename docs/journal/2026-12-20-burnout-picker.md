# Complete the load picker on a guest call

## Problem

After selecting Load Profile and backing out of an empty list in Burnout Dominator, the image sometimes stopped at a dark gradient. The profile editor worked when entered directly. Vblank interrupts and the main thread continued, while the game kept its presentation loop suspended.

## Investigation

A trace of the failing run showed a PROCESSING poll and the host reply in vblank 4442. Update saw FINISHED in 4443 and returned `ERROR_UTILITY_INVALID_STATUS`. Burnout entered the error path, which skipped its normal display resume call. When the same answer arrived after Update, the next poll observed FINISHED and normal shutdown worked.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/Dialog/PSPSaveDialog.cpp#L1061-L1079) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java#L851-L904) advance the visible dialog during an update. Changing thread priorities or delaying the graphics queue would leave the asynchronous transition possible.

## Change

Keep the numeric result of the browser picker in the dialog until the next status poll or update. Publish the result and status together. An update that consumes the reply returns success. Further updates on a finished dialog still fail. Unanswered host requests stay outside save states. A completed answer survives restoration without opening another dialog.

## Verification

- The new interleaving test returned 0x80110001 before the fix. Both that test and the snapshot between the reply and the next call now pass.
- In Chrome, four successive Load / Back cycles on an empty profile list all returned to the menu. The response preceded Update three times and preceded the next poll once. The tracing hook recorded the game releasing its presentation hold on all four exits. The test continued into World Tour without saving.
- Build, 414 unit tests, server check and 19 PSP savedata tests passed. The browser check covers a single caller and the empty list. Populated and damaged lists have automated coverage.

## Screenshots

The profile menu after Cross on Load Profile, followed by Circle to leave the empty list. Both captures use the same settings. The old run remained on the gradient. The menu background animates after the fix.

![Before, Burnout Dominator after leaving the empty load dialog](./images/2026-12-20-burnout-picker/before.png)

![After, Burnout Dominator after leaving the empty load dialog](./images/2026-12-20-burnout-picker/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
