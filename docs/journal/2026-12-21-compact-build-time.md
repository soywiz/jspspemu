# Shorten the build time

## Change

The time in the lower right keeps the build date and minute and drops the visible zone suffix. The full ISO timestamp remains in the time element and the tooltip. The shorter line fits in the same monospace typeface even at 320 pixels.

## Verification

The browser regression checks require the compact date and minute. Launcher tests passed at three sizes with animations enabled and reduced. At 320 pixels the time starts eight pixels after Back. Both screenshots use the same local build timestamp and reduced motion.

## Limits

The value remains in UTC so the same build has the same label across devices.

## Screenshots

The revision and minute stay in place while the time line gets shorter.

![Before, portrait build time](./images/2026-12-21-compact-build-time/before.png)

![After, portrait build time](./images/2026-12-21-compact-build-time/after.png)

## Prompts

> el utc lo puedes quitar

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
