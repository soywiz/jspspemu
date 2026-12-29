# Keep the FPS counter visible when pinned

## Change

The player FPS counter is a toggle button. A press pins it in the player bar so it remains visible and clickable during idle. Press it again and it hides with the bar. The pressed state lasts for the page session and survives opening and closing the launcher. An active counter moves below the other buttons on layouts that usually hide it for space.

The idle selector treats pointer hover over the counter separately from other controls. A cursor parked over the pinned counter allows the rest of the bar to fade. The player keeps its existing keyboard focus behavior and announces the toggle state and current FPS through the button.

## Verification

The browser regression failed on the previous build and passed on the updated player. Muted headless Chrome with Apple WebGPU played the bundled cube demo. Mouse and keyboard activation, the second click from idle, menu and resume, and touch activation after resizing from 390 to 320 CSS pixels passed.

Both crops show the idle bar area at the top of the same running demo and viewport. The top strip is outside the animated cube scene.

![Idle bar on the previous build](images/2026-12-29-pin-fps-counter/before.png)

![Pinned FPS button with the other controls faded](images/2026-12-29-pin-fps-counter/after.png)

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
