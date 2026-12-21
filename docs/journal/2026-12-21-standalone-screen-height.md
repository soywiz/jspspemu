# Fill the bottom of the portrait Home Screen player

## Problem

The installed player still had a persistent black band below the menu on a simulated iPhone 17 Pro. This was separate from the horizontal focus shift. A local probe measured a 402 × 874 screen and an 812 pixel visual viewport. The difference matched the 62 pixel top inset. The existing percentage height produced the same 812 pixel player.

## Change and investigation

Use the physical screen height in CSS pixels as an upper bound for a full-width portrait Home Screen app. Extend the root by at most the top safe area, then let the fixed body inherit that height. Regular browser tabs do not use the correction.

Extending only the player clipped the footer because the root stayed short. Fixing the body to all four edges also stayed at 812 pixels. Removing the bound whenever innerHeight temporarily reached 874 let the gap return after landscape rotation. The bound now stays in place at full width.

## Verification

The build, 559 unit tests and 11 web tests passed. The iPhone simulator measured 874 pixels after launch, 402 in landscape and 874 after returning to portrait and opening Settings. A Chromium layout test using the standalone stylesheet and emulated insets failed when the height bound was removed and passed when present.

## Limits

Checked on the iOS simulator. Hardware, split windows and other OS versions can differ.

## Screenshots

The same Games selection in the local test installation, with its viewport measurements overlaid. The launcher fills the previously black bottom area. The clock and live wave phase differ.

![Before, iPhone Home Screen layout with viewport readings](./images/2026-12-21-standalone-screen-height/before.png)

![After, iPhone Home Screen layout with viewport readings](./images/2026-12-21-standalone-screen-height/after.png)

## Prompts

> al pulsar en modo portrait en safari app instalada en configuración se desplaza todo a la izquierda unos píxeles y sale una franja negra a la derecha durante una fracción de segundo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
