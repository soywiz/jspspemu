# Switch presentation filters with F8 and F9

## Change

F8 toggles FXAA and F9 toggles FSR 1 through the existing launcher controls. A short localized notice shows the setting and the FSR resolution threshold. Exposed the keys in Controls and with aria-keyshortcuts. The handler ignores repeated presses, modifiers, active dialogs and text entry. F6 and F7 remain available to the browser.

## Verification and limits

The [browser test](../../test/console.browser.ts) failed at Handle F8 before the change. It passed on the updated launcher and checked persistence, independence, key repeat and modifiers. In Chrome at 3840 × 2160, the Lights demo stayed at 60 FPS, F8 changed the smoothing setting and F9 switched the output between 1088 and 2160 lines in both directions. The build, 535 unit tests and four server checks passed. Browser or OS shortcuts can still intercept function keys before they reach the page.

## Prompts

> permite togglear FXAA y FSR con F6 y F7

> con F8 y F9 perdón

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
