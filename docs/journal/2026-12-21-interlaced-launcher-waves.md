# Move the folds across the launcher background

## Problem

The launcher translated, skewed and scaled two fixed groups. Every crest stayed in the same part of its underlying path. Moving the original control points separately improved the motion, but the sparse curves still tended to rise together. An intermediate version also put line breaks inside CSS path strings. Chrome discarded those declarations and hid the affected paths.

## Change

Used the [PSP music menu](https://manuals.playstation.net/document/en/psp/current/music/options.html) as a visual reference for the translucent edges. Generate two original ribbons with distinct wavelengths and periods. A signed width reverses the order of the edges along each ribbon. Eight samples with matching cubic segments let CSS move the folds continuously across the screen. Nested fills soften the edges. Only the menu uses these animations. The SVG retains a static shape for reduced motion.

## Checks and limitations

The original failed the new local path check. In Chrome the two edges exchanged vertical order near the middle between zero and six seconds. Sampled all 30 paths every 250 ms for 19 seconds. All remained visible. Keyboard and curvature checks passed at 1366 × 768, 390 × 844 and 844 × 390, plus desktop reduced motion. The first demo check changed just the URL fragment on an open launcher and timed out. A fresh navigation with the Cube sample at 4× ran at 60 FPS. Counted 33 active background animations in the menu, zero during play, 33 on Escape and zero after resuming. Build, 528 unit tests and four server checks passed. Other browser engines and exact original animation timing are unverified.

## Screenshots

Games in the Spanish launcher at 1366 × 768. Chrome animations were paused at 3.6 seconds in each build. The clock reflects the capture time.

![Before, launcher ribbons crossing behind the game actions](./images/2026-12-21-interlaced-launcher-waves/before.png)

![After, launcher ribbons crossing behind the game actions](./images/2026-12-21-interlaced-launcher-waves/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> las ondas del fondo del menú se mueven, pero no cambian su curvatura. Estaría bien que hiciesen el movimiento de la ola cambiando el desplazamiento de la curva

> igual puedes animar la curva con js si con css no es posible?

> y en cuanto al fondo lo ideal sería que las ondas se entrelazasen moviéndose mira el de la psp original

> o ya lo estás haciendo?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
