# Show installation progress and animate launcher navigation

## Problem

The installer showed the same message for the entire transfer. Fetching a URL as a single blob and adding a File to IndexedDB gave no intermediate byte counts. The original idle waves were subtle, and the active row and section underline jumped between selections.

## Change

Copy local games in 4 MiB slices and stream HTTP responses into the browser's private file system. The progress bar shows the count and percentage when the size is known. When the response omits the length it shows the received amount and animates without guessing a total. A failed or cancelled transfer removes the partial file. Publish the completed file reference and its PSP metadata together in IndexedDB. Older File records still load.

Move the two wave layers independently. Slide the active underline and the incoming section in the direction of navigation. Animate row displacement after the selected item changes height, while keeping focus on the new item. Respect the system setting for reduced motion.

## Verification

- Before the change the byte count test failed. In Chrome with both motion preferences, the launcher, touch and installation checks passed. They cover reopening the file, metadata, cancellation after part of a multi-chunk copy, and a response without Content-Length.
- A 1,255,243,776-byte local disc reached the exact byte count. After a reload the installed game reached the Rockstar splash screen.
- At localhost on port 8001 the controlled URL transfer completed and Cube sample ran at 60 FPS. Fullscreen, slot 3 save and load, cancelling a CPU change, choosing 2× and resuming all worked without page errors.
- The build, 522 unit tests and three server tests passed.

## Limits

Browsers without private writable files fall back to storing the File directly in IndexedDB. That local write has no intermediate byte count. A browser crash during a copy may leave an unlisted file in private storage.

## Screenshots

The same URL installation in Chrome at 1280 × 720, with the response paused. The updated dialog shows 56% of the bundled ISO and offers Cancel. The animated backdrop was captured at different times.

![Before, URL installation in the launcher](./images/2026-12-21-install-progress-and-motion/before.png)

![After, URL installation in the launcher](./images/2026-12-21-install-progress-and-motion/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> saca una barra de progreso mientras se instala, haz que el fondo se mueva un poco más y que al cambiar entre opciones se anime mejor

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
