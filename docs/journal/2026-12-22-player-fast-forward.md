# Fast-forward in the player bar

## Problem

The browser player waited for real time to catch up with the PSP clock even when it could run faster. Both idle VBlank waits and the pacing used by busy display or movie loops can limit throughput.

## Change

The double arrow toggles fast-forward for the current session on the main thread or through the CPU worker. It stays accessible after the bar fades and switches off when the launcher opens. The control is localized and reports its pressed state. The clock cancels the outstanding host sleep on entry, dispatches guest deadlines in order and resets its wall-time baseline on exit. Guest interrupts, buffer latching and draw completion still run. The setting is independent of the save slot.

## Investigation

Removing host sleeps alone let the guest race through thousands of VBlanks while a draw was still in flight. Yielding at VBlank and waiting for pending renders keeps the clock aligned with completed work. In the main-thread path, returning to normal speed then left Lights at zero flips with one waiter still attached after the GPU reported completion. A test with two simultaneous waiters reproduced the missed wake. Signal1 now takes a snapshot when dispatching to multiple listeners so that a listener removing itself cannot skip its neighbor.

## Verification and limits

- Built the player and ran 605 unit and 11 server checks. The new tests cover timer ordering, cancelling both host pacing paths, save-state independence and simultaneous render waiters. An initial assertion on fractional microseconds varied by a rounding bit. The test now checks the actual deadline and timer callback.
- Chrome with WebGPU and Lights, measured in 1.4 second windows. With two workers the guest issued 84, 958 and 84 framebuffer changes before, during and after fast-forward. On the main thread it issued 84, 1059 and 84. With a renderer worker alone the counts were 55, 163 and 83. These are guest submissions, not physical monitor refreshes. The browser still controls visible presentation.
- Checked tap handling, idle hit testing, the launcher reset and quick save/load at 320 × 600, 390 × 844 and 844 × 390. Also checked toolbar fit with the camera control visible. No physical phone was used. The achievable speed depends on the game and host. In Coded Arms Contagion combat at 4× the guest advanced 1.864 seconds in 1.501 seconds, then returned to normal pacing.

## Screenshots

Bundled NeHe tutorial 02 at 960 × 544 with both workers and the bar visible. The static scene updates its FPS text once per second.

![Before, player bar above the NeHe triangle and square](./images/2026-12-22-player-fast-forward/before.png)

![After, player bar above the NeHe triangle and square](./images/2026-12-22-player-fast-forward/after.png)

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
