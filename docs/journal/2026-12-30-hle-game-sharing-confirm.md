# Keep Game Sharing open when the host presses confirm

## Problem and change

Burnout Legends advertises its demo while the utility shows a Back button. The player focused Back and routed PSP confirm and Start to that focused action. Pressing X canceled the utility and withdrew the offer. Confirm and Start now leave a cancel-only dialog open. The regional PSP cancel button and the visible Back control still cancel it. [Burnout Legends manual](https://manuals.plus/m/1c3f6b55579a5773031230642a80b1e2a8af733fed2280235209222a0fba2538.pdf#page=15)

## Verification

- The browser regression failed before the change with both motion preferences. It now verifies the confirm and cancel keys under both PSP button conventions. The existing savedata and confirmation checks also pass.
- Ran the same European Burnout Legends disc in Chromium with the Wasm backend and WebGPU on both builds. With the receiver searching, X canceled the offer on the original build and the game's utility recorded result `2`. On the updated build, X and Start left the offer visible. The receiver selected the offer, received the 5,091,376-byte demo and booted it. The separate legacy result-field issue still prevented the original sender from starting its race on this build.
- Build passed. All 1,508 unit tests and 14 server tests passed. Physical PSP input timing remains unverified.

The host was already advertising Burnout Legends when X was pressed in each capture.

![Burnout Legends canceled its Game Sharing session after X](images/2026-12-30-hle-game-sharing-confirm/before.png)

![The Game Sharing utility continued waiting after X](images/2026-12-30-hle-game-sharing-confirm/after.png)

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Exact model `Unavailable (not exposed by runtime)`
