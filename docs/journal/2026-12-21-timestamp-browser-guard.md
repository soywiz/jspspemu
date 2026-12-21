# Check timestamp presence through the HTML attribute

## Problem

The compact timestamp check passed in Chromium, but the project type checker reported TS2774 on the dateTime truthiness test.

## Change and checks

Use hasAttribute to distinguish a stamped build from the optional fallback at runtime. The build, 555 unit tests and 11 web tests passed. This only changes the browser test guard.

## Prompts



## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
