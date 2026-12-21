# Keep launcher icons centered during selection

## Problem

The first frame of a down press moved the Install icon from (352, 402) to (349, 416) at 1280 × 720 before settling at (352, 393). Compensating for row tops missed the height change. Scaling the whole row around its left edge also moved the icon horizontally.

## Change

Reserve space for the larger selection, scale the icon about its own center and transition text and detail size independently in CSS. Remove per-row layout reads and scripted transforms. This keeps both adjacent rows and the selected icon in their columns.

## Verification

The previous implementation failed the center check. A first version of the check also captured the horizontal section entrance, so the test now finishes that separate animation first. The three icon centers stayed within one pixel at the start, 90 ms and end of the down press at 390 × 844, 844 × 390, 1049 × 816, 1280 × 720 and 1440 × 900. Chrome touch, reduced motion and installation checks, the build, 522 unit and three server tests passed. Long installed titles can still wrap and increase their row height.

## Screenshots

The first frame of the same down press from Load to Install in Chrome at 1280 × 720. The earlier capture has already snapped the title sizes and shifted the icon. The updated capture preserves the previous positions as the transition begins.

![Before, first frame of launcher selection](./images/2026-12-21-center-launcher-selection/before.png)

![After, first frame of launcher selection](./images/2026-12-21-center-launcher-selection/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> la animación del cambio del menú está como desalineada, no aparece centrada sino que se hace zoom desde arriba

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
