# Verify The 3rd Birthday through the first battle

## Question

Could the European release maintain its cadence, play audio, write system data and resume both video and gameplay in the browser?

## Verification

Tested ULES01513 in isolated Chrome at 4× with the JavaScript backend and both workers. The game created a 16,400-byte SYSDATA.BIN. The opening showed 175 distinct frames over 5.803 seconds with 282 complete audio callbacks. After reloading the page and restoring slot 1, the intro showed 133 distinct frames over 4.410 seconds with all 188 audio callbacks filled.

Walking in the street after slot 2 produced 243 presentations in 8.103 seconds and 486 vblanks. All 375 audio callbacks were filled. After another fresh load, slot 5 resumed the first battle. Firing and backing away yielded 275 presentations in 9.260 seconds, 552 vblanks and 422 full audio callbacks. Guest time advanced 9.208 seconds in 9.270 seconds of host time. Neither gameplay interval required canvas readback.

## Classification and limits

Moved the local disc from @untested to perfect for the tested route. The screenshots document progression during play. No emulator code changed. No other soldiers were nearby for the attempted host switch, so changing hosts and later missions remain unverified.

## Screenshots

Two points in the same encounter after restoring slot 5 at 4×. The camera moves as the player backs away and fires. Compare the enemy health and ammunition indicators.

![Before, The 3rd Birthday first Twisted encounter in the snow](./images/2026-12-21-third-birthday-combat/before.png)

![After, The 3rd Birthday first Twisted encounter in the snow](./images/2026-12-21-third-birthday-combat/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
