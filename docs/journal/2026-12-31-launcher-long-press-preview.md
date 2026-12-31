# Preview launcher entries on a touch hold

## Change

Holding a launcher entry for 420 ms selects and focuses it through the same path as mouse hover. For installed games, selection starts the existing background preview. Releasing after the hold consumes the pointer click so the selected game stays in the launcher with its preview visible. A new short tap opens the game normally.

The hold shares the launcher's touch gesture handling. Moving more than 10 CSS pixels or receiving a pointer cancellation stops a pending hold. Native scrolling and horizontal tab swipes remain available. Text fields and separate remove buttons are outside the entry gesture.

## Verification

A local installed copy of the bundled Lights sample carried a synthetic PNG background and no preview audio. The test confirmed the mouse-hover background, cancellation on a scroll, the background while holding, suppression of the release click and a subsequent short tap that ran the demo. The baseline lacked the touch preview and failed at the holding check. The fix passed in headless WebKit with an iPhone profile and Chrome with an Android profile. The Chrome run also used touch events sent through the browser input session. The existing tab-swipe flow passed in both browsers.

An ephemeral WebKit context failed to store the test File in IndexedDB. A fresh temporary persistent profile reproduced the baseline and verified the fix without changing the product's storage path. The web build passed.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
