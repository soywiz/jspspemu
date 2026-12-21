# Give the game the full viewport and put browsing in a PSP-style launcher

## Problem

The desktop page squeezed the PSP picture between toolbars and a demo list. Updating only its markup left the old bundle looking for removed buttons and the demo label. That combination stopped on a blank page. A quick touch could also start and finish between two controller samples.

## Changes

- Replaced the player at the root URL with a four-section launcher, a collapsible in-game bar and a separate five-slot dialog. The settings and developer panel share one CPU selection. Both warn before restarting a running game.
- Stored installed files separately from the Memory Stick in IndexedDB. Games appear immediately below the three launch actions. Deletion requires confirmation. The launcher blocks guest input while visible.
- Used Pointer Events with per-contact tracking for diagonal movement, slides and independent analog and action input. Retained unsampled taps until the next sample. The landscape controls overlay the canvas and portrait controls sit below it.
- Replaced the unused player Dropbox hook with a session-scoped authorization code flow using PKCE. The user can upload the Memory Stick explicitly. All blocks must pass the digest check before a single local restore transaction. The index is published last.

## Verification

The shell structure test failed on the old page, then passed on the new one. The browser test reproduced the lost tap before the input change. TypeScript, the build, 519 unit cases and 3 server checks passed. Chrome at localhost:8001 loaded all 57 demos with no new page errors. Tested keyboard navigation, backend selection, installation of two local demos and launch after reloading. Chrome's touch emulation exercised a diagonal, Cross and the analog stick simultaneously in controller.elf. The worker reported 0x4030 with X at 255, then 0x4080 after sliding left, then 0 at rest with both axes centered.

## Limits

Checked Dropbox against intercepted endpoints with a disposable five-byte save, including rejection of a corrupted block. No real account or registered redirect URI was tested. Backups are manual. Restore retains unrelated files and needs space to validate the full backup. A physical phone and physical gamepad remain to be checked.

## Touch layouts

The same NeHe lesson at 4× after rotating the simulated viewport. The cube keeps rotating between captures.

![Portrait with the controls below the game](./images/2026-12-21-psp-console-home/portrait.png)

![Landscape with the controls over the game](./images/2026-12-21-psp-console-home/landscape.png)

## Screenshots

Chrome at 1280 × 720 before loading a game. The second capture uses the launcher at the same root address.

![Before, player home at 1280 × 720](./images/2026-12-21-psp-console-home/before.png)

![After, player home at 1280 × 720](./images/2026-12-21-psp-console-home/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> quiero que rediseñes la página del emulador completamente. El display del juego debe cobrar 100% protagonismo, ocupando todo el ancho y la mayoría del alto, en landscape con pantalla táctil debemos tener los botones de psp translúcidos encima solapándose, en vertical debajo. Deben funcionar como se espere; ahora mism oestá roto. Full screen debe estar disponible fácil. Elegir CPU backend lo mueves a developer tools.
> Debe haber un mini sistema operativo con estilo similar a la psp y bonito para cargar las demos. Si nos pasan iso por url hacemos streaming, debemos tener un botón/opción para instalar juego y otro botón para cargar juego. El mini sistema operativo de carga de juegos debe ser accesible con botones y por pantalla tácil. La primera opción debe ser cargar juego y la segunda instalar juego y la tercera cargar juego de url. Debemos poder hacer login en dropbox para guardar ahí la memory stick, los savestates más sutiles

> haz que dropbox sea una opción dentro del sistema operativo, pon subsecciones:
>
> juegos -> carga, instalación y listado de juegos instalados
> demos -> las demos que ahora se eligen con ratón
> configuración -> dropbox, xBRZ, render scale, etc.

> y una sección de about también

> lo que quiero es que en localhost:8001 salga el diseño nuevo

> en configuración también deberíamos poder elegir backend de javascript

> juegos instalados deben salir directamente

> sin estar dentro

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
