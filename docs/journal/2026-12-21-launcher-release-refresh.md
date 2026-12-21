# Identify the running player and refresh only the web app

## Problem

The launcher did not show which Cloudflare revision was running. Clearing all site data to force an update could remove games and saves. The installed player also left a strip below the launcher in iOS 26.5.

## Change

The header reads the eight-character revision from the loaded app script. Unversioned development builds display dev. The About action checks for a fresh launcher and asks the service worker to reload its fixed asset list together if the revision is unchanged. Changed revisions load their own assets on navigation. No game storage, account, settings, or other caches are erased. While a game is running the action asks the player to close it first. Use the root height in standalone mode to avoid the shorter dynamic viewport on iOS.

## Verification

The previous build lacked the action and current-release refresh logic. The build, 555 unit tests and ten web tests passed. In a Chromium mobile context, seeded an outdated icon and an unrelated cache, disconnected, then retried online. Offline failure left the page usable. Refresh replaced the outdated icon with the 9,050 byte file, kept the unrelated response and retained the user's 3× setting. With Lights open, the action stayed on the current session. Checked the full revision label at widths from 320 to 1280 CSS pixels. A first pass put the fullscreen button too near the edge at 320px, so very narrow screens place the revision below the wordmark.

## Limits

The action refreshes player files. iOS controls the artwork and name of shortcuts already pinned to the Home Screen.

## Screenshots

The Games tab at 390 × 844. Local development shows dev next to the wordmark.

![Before, launcher version label](./images/2026-12-21-launcher-release-refresh/before.png)

![After, launcher version label](./images/2026-12-21-launcher-release-refresh/after.png)

The About panel at the same size, with the player refresh action next to the project link.

![Before, About panel](./images/2026-12-21-launcher-release-refresh/about-before.png)

![After, About panel](./images/2026-12-21-launcher-release-refresh/about-after.png)

## Prompts

> cómo invalido la caché? y cómo sé qué versión estamos usando? puedes colocar la versión en el xmb/mini sistema operativo de loader?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
