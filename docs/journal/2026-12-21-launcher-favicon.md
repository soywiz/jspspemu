# Give the launcher its own tab icon

## Problem

The launcher declared no icon. A game could supply one through ICON0.PNG, but the tab had no emulator identity before launch or after closing the game.

## Change

The launcher now uses a small SVG handheld with a yellow play button, a white shell and a blue background. The build copies the icon from `src/ui/favicon.svg` and versions its URL alongside the stylesheet on Pages. The existing game icon link still takes precedence while a game is open.

## Verification

The markup and deployment assertions failed on the earlier HTML. The build and all six server tests passed with the change. Chrome loaded the SVG on localhost, added the game icon when starting the bundled Cave Story PBP, then left only the launcher icon after closing the game. There were no page exceptions.

## Limits

The preview checks Chrome's SVG rendering. Browser tab caches and pinned tabs on other platforms can behave differently.

## Screenshots

The same Chrome preview renders the launcher's declared icon at 16, 32 and 96 pixels on dark and light backgrounds. Empty image slots show the missing link on the earlier build.

![Before, launcher icon size comparison](./images/2026-12-21-launcher-favicon/before.png)

![After, launcher icon size comparison](./images/2026-12-21-launcher-favicon/after.png)

## Prompts

> haz un favicon molón para la web

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
