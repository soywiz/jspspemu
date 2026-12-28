# Pause the current game in the launcher

## Problem

Opening the launcher for a running game blocked controller input while CPU dispatch, guest timers, and audio continued. The game could advance while the player changed a setting or considered whether to close it.

## Change

The launcher now requests a player pause through both browser controllers. The runtime stops dispatch, freezes the guest clock and host controller sampling, and resumes with a fresh host timing baseline. Web Audio suspends with its queued samples. Save-state and PSP power transitions retain their own dispatch and timing controls. A save-state operation already in progress can finish before the pause takes effect.

The launcher keeps the pause when navigating or cancelling the close confirmation. Confirming close tears down the paused session and the next game starts normally.

## Verification

- The regression test failed before the pause API was wired. It now covers a stopped guest clock, a pending timer, VBlank, coexistence with a snapshot dispatch pause, and stopping while paused.
- The TypeScript check and web build passed. The unit and isolated-server suites passed with localhost access enabled. Four PSP autotests passed for VBlank phase, multiple VBlank waits, framebuffer switching, and GE queues.
- In Chrome with WebGPU, the bundled cube demo stopped rendering and its AudioContext suspended on opening the launcher. Settings and a cancelled close left it paused. Resume restarted rendering and audio. Confirming close cleared the session, and loading the demo again started a new session. The same flow passed on the main thread, with a renderer worker, and with split CPU and renderer workers.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
