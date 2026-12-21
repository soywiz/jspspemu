# Exchange crests and troughs in the launcher

## Problem

The strongest term of each ribbon travelled across the display, with a second transform moving the entire group. Stretching the same SVG to portrait also turned light specks into vertical dashes. The new equal-scale check failed at 390 × 844 before the change.

## Change

Two standing waves trade amplitude over each cycle. The first bend inverts and the shorter one keeps the curve moving through the midpoint. The edges still fold and cross on independent 10 and 14 second periods. Native SVG interpolation uses 24 samples per period. The lights have a separate viewport and a circular radius in CSS pixels.

A nested SVG initially left the ribbons running when the outer timeline was paused in Chromium. The measured inner clock stayed at 0.417 seconds while the outer clock sought from 0 to 10 seconds. Sibling SVGs put the animations directly on the timeline that the player pauses for gameplay and reduced motion.

## Verification

The build, 555 unit tests and 11 web tests passed. The browser launcher checks passed at widths 390, 844 and 1280 with both motion preferences. They sample two fixed horizontal positions for opposite height changes, the intervening bend, and the crossing of the two edges. Lights reached 60 FPS in Chrome with the wave timeline paused. Returning home resumed it, and changing the motion preference paused and resumed it live.

## Limits

The captures use the Spanish Games tab with Load game selected. Both builds were sought to the indicated times relative to their own animation start. The wall clock and the original secondary animation offset differ. These checks cover path geometry and motion preferences, not battery use on physical phones.

## Screenshots

At 0 seconds the portrait lights keep a round outline.

![Before, portrait at 0 seconds](./images/2026-12-21-launcher-wave-curvature/before.png)

![After, portrait at 0 seconds](./images/2026-12-21-launcher-wave-curvature/after.png)

At 5 seconds the primary curve has exchanged its high and low points.

![Before, portrait at 5 seconds](./images/2026-12-21-launcher-wave-curvature/half-before.png)

![After, portrait at 5 seconds](./images/2026-12-21-launcher-wave-curvature/half-after.png)

At 2.5 seconds the shorter bend fills the middle of the cycle.

![Before, desktop at 2.5 seconds](./images/2026-12-21-launcher-wave-curvature/desktop-before.png)

![After, desktop at 2.5 seconds](./images/2026-12-21-launcher-wave-curvature/desktop-after.png)

## Prompts

> las ondas del fondo del menú principal n ome convencen, la parte de mayor amplitud debería bajar y la de menor amplitud subir, pero ahora mismo es como que se desplaza y poco más no veo un ajuste en la curva también veo círculos pequeños estirados que imagino que simulan brillitos, pero quedan algo raros al ser así estirados

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
