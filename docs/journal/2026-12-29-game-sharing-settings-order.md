# Put Game Sharing second in Settings

## Change

The Settings menu now places Game Sharing immediately after Dropbox. The browser test checks the first two visible entries and opens the reception dialog through the second entry.

## Verification

The browser regression failed on the earlier markup because Memory Stick was second. The new order, reception dialog, and paired Ad Hoc captures passed in Chrome. The production build passed. Both screenshots use the Spanish UI in Chrome at 980 × 850, with Settings open and Dropbox selected.

![Settings with Dropbox followed by Memory Stick](images/2026-12-29-game-sharing-settings-order/before.png)

![Settings with Game Sharing directly below Dropbox](images/2026-12-29-game-sharing-settings-order/after.png)

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
