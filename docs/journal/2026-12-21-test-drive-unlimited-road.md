# Verify the first drive in Test Drive Unlimited

## Route

After the [UMD fix](2026-12-21-test-drive-unlimited-umd.md) and [palette transfer change](2026-12-21-test-drive-unlimited-clut16.md), picked a new game offline, played the airport movie and rented the Ford GT for 30 minutes. Saved slot 4 at the first navigation prompt. The D-pad changed traction settings. Analog right steered onto the road with traffic.

## Verification

- Chrome, JavaScript, both workers, 4× and interpolation off. Restored slot 4, accepted the prompt and held Cross for 1.45 seconds, then Cross and analog right together for 1.03 seconds. Accelerated through 95 km/h.
- 98 frames in 4.906 seconds, 294 vblanks. All 97 observed intervals between display swaps were exactly three vblanks. Guest time advanced 4.905 seconds over 4.902 host seconds. The 20 FPS observed on this route is the game's submission cadence in this run. The same setup showed 30 FPS in the menu.
- No synchronous canvas downloads. The last six seconds of audio had 281 full callbacks containing signal. The first drive during warm-up had two empty callbacks.

## Limits

Moved to `ingame`. No physical-hardware comparison, extended route, network mode or full event tested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
