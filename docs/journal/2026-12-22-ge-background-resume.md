# Resume a pending GE command after background suspension

## Problem

The CPU worker treated five seconds of wall time as a failed graphics command. With Lights running, blocking the GE for 6.7 seconds while the document was hidden stopped both workers. The player still reported an active game, with a black canvas, a 0 FPS counter and actions for a terminated session.

## Change

The page publishes a visibility generation in the shared mailbox on visibility, page cache and freeze events. A message on the CPU queue could not be handled while that worker was inside `Atomics.wait`. Odd generations mark hidden intervals. A changed generation also identifies a round trip that finished before the worker woke up. Recheck the reply sequence on timeout and keep waiting for the original command across these intervals. A continuous foreground timeout and a negative reply still fail.

A fatal worker error now clears the launch, state controls, title, URL fragment, frame counter and game actions through the same cleanup used for a manual close. Old state requests cannot update the next launch. The PSP dialog is a sibling of the screen so it stays interactive when the launcher makes the screen inert.

## Investigation and verification

- The mailbox tests and the launcher failure check failed before the change. The new tests cover suspension across several waits, a complete hide and show during one wait, a reply racing the deadline, foreground timeout, failed replies and a fatal error with the state selector open.
- In Chrome and WebKit, blocking the GE longer than five seconds across simulated visibility changes preserved both workers. WebKit also continued at 60 FPS across pagehide and pageshow. In the foreground, the same failure returned to the launcher. Both browsers opened Lights again at 60 FPS without a page reload.
- A scripted click initially passed while a pointer click could not dismiss the error on an inert screen. Moving the dialog and repeating the pointer test resolved this. System dialog checks passed with normal and reduced motion in both engines.
- The first Chrome tab-switch probe kept reporting a visible page and one-second timer ticks under Playwright focus emulation. In a separate temporary Chrome profile I observed an actual hidden transition, 8.3 seconds frozen, resume and a visible transition. The worker had been delayed for 7.2 seconds. Lights continued at 60 FPS with no error.
- The player build, 583 unit tests and 11 server checks passed. The tests used desktop browsers. An installed app on a physical iPhone remains unverified. If the OS discards the process entirely, the live game is lost.

## Screenshots

Chrome, Lights with split workers. Both captures follow a 6.7 second GE delay across the same simulated background interval. The rotating object continues on the updated build.

![Before, Lights after a background delay](./images/2026-12-22-ge-background-resume/before.png)

![After, Lights after a background delay](./images/2026-12-22-ge-background-resume/after.png)

Chrome, Games after acknowledging a fatal GE timeout in Lights. The earlier build required opening the menu manually. The updated player returns to Load game and removes both stale actions.

![Before, launcher after a fatal GE error](./images/2026-12-22-ge-background-resume/launcher-before.png)

![After, launcher after a fatal GE error](./images/2026-12-22-ge-background-resume/launcher-after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
