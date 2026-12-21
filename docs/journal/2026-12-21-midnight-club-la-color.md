# Avoid downloading adjacent color effects in Midnight Club L.A. Remix

## Problem

After [bounding the depth lookup](2026-12-21-midnight-club-la-depth.md), two downloads per presentation remained in the ULES01144 profile menu. A repeated RGB565 texture used 64 × 64 pixels followed by rows of a 256-wide RGBA5551 effect. A vertical flip and a second tiled screen reduction also read the entire 512 × 512 color view, including a partial row of a separate target.

## Change

- Use the existing native 16-bit decoder for complete rows that fit in a wider snapshot. Keep the saved words in the original framebuffer format.
- Bound the vertical range of through-mode RGBA reductions even when the sprite endpoints reverse V or successive tiles differ in width. Limit this to LCD source heights and preserve both filtering margins.
- For small RGB565 targets, preload the full inclusive scissor up to half the LCD height while retaining the existing pixel budget. The first draw restored 128 rows, then a later draw needed row 128 after the render pass had started. That one 256-byte read downloaded a whole target.

## Checks and limits

- Before the change the new tests observed an unbounded texture, an unnecessary download, and a second draw resolving the previous surface. An early version also accepted a 273-row source. The existing limit test caught it. The final build passed 544 unit tests, four server checks, 16 WebGPU restoration tests and 19 PSP graphics fixtures.
- In Chrome at 4× the same profile menu went from 131 presentations in 5.001 seconds to 160 in 5.004 seconds. The 128 × 129 readback disappeared. The remaining 256 × 320 download moved to the two filter rows at `0x04754000` after the mirrored depth surface. The guest advanced 2.67 seconds in five, so performance remains below target.

## Screenshots

Slot 1 with JavaScript and both workers, 4×, interpolation off. Traffic behind the panel moves with the guest clock.

![Before, Midnight Club L.A. Remix profile menu](./images/2026-12-21-midnight-club-la-color/before.png)

![After, Midnight Club L.A. Remix profile menu](./images/2026-12-21-midnight-club-la-color/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
