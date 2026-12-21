# Follow browser language preferences and expose the PSP language setting

## Problem

The launcher was fixed to Spanish. The emulated system checked a single browser tag and treated zh-CN as traditional Chinese. Explicit selection was missing from Settings.

## Change

The launcher now uses the first supported language in the browser's preference list and falls back to English. Simplified and traditional Chinese respect the script tag before region. The selector lists the browser default and all twelve PSP languages under their native names. An explicit choice persists locally. The running controller and CPU worker receive the selection and new sessions start with that PSP system language.

Translated the Games, Demos, Settings and About menus, dialogs, file browser and status labels. Only the initial markup and known messages are bound. Game names, paths and external strings keep their original spelling.

## Investigation notes

The original language test returned 1 instead of 3 for a browser with Catalan followed by Spanish. The first mobile layout at 320 × 568 allowed long translated tab labels to exceed their columns. Letting the small-height breakpoint respect the available width resolved that overlap.

## Verification

The build, 524 unit tests and four server checks passed. All 20 selected PSP integration tests passed, including utility/systemparam and 19 savedata cases. Chrome checked the twelve languages and the automatic choice, launcher, file browser, touch input and installation with normal and reduced motion. A Japanese profile booted the bundled Cube demo in Spanish after reload. The start message carried language 3 and subsequent choices sent 4 and 0 to the running worker. Checked widths at 320 × 568, 390 × 844 and 844 × 390 in every language.

## Limits

Some games cache the system language at startup or supply their own dialog language. Technical developer diagnostics remain in English. A browser layout pass does not validate every translation with native speakers.

## Screenshots

Settings in a fresh Chrome context using ja-JP at 1049 × 816. No language override or saved game was present.

![Before, Settings in a Japanese browser](./images/2026-12-21-psp-language-settings/before.png)

![After, Settings in a Japanese browser](./images/2026-12-21-psp-language-settings/after.png)

At 320 × 568 the German Settings label initially overlapped its neighbors. The final tabs fit in each column.

![Before, small](./images/2026-12-21-psp-language-settings/small-before.png)

![After, small](./images/2026-12-21-psp-language-settings/small-after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y ese minisistema operativo está traducido a varios idiomas y usa el idioma del navegador?  en settings deberíamos poder cambiar el idioma de la psp, por defecto del navegador y luego idiomas específificos soportados por la psp

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
