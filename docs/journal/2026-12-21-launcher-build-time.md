# Include UTC time in the running build label

## Problem

The build date alone could not distinguish two builds of a revision on the same day.

## Change

Stamp the app bundle with an ISO timestamp. The footer shows hours and minutes in UTC alongside the revision and date. The time element and the tooltip keep the complete timestamp. Very small phones use tabular digits in a shorter typeface.

## Verification

The build, 555 unit tests and 11 web tests passed. The server test checks the timestamp down to milliseconds. The label fit beside Back at 320, 390, 844 and 1280 CSS pixels in Spanish. At 320 pixels the Back button ended at 188 pixels and the label started at 195 pixels.

## Limits

The clock at the top still follows the local device time. Builds within the same minute have the same visible time.

## Screenshots

Spanish Games tab at 390 × 844 with reduced motion. The development server restarted between captures and picked up the new HEAD and time.

![Before, portrait build timestamp](./images/2026-12-21-launcher-build-time/before.png)

![After, portrait build timestamp](./images/2026-12-21-launcher-build-time/after.png)

The same screen at 1280 × 720 shows the revision and UTC time on one line.

![Before, desktop build timestamp](./images/2026-12-21-launcher-build-time/desktop-before.png)

![After, desktop build timestamp](./images/2026-12-21-launcher-build-time/desktop-after.png)

## Prompts

> además del sha1, y de la fecha guarda también la hora de la build

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
