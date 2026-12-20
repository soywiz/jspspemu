# Account for thread polling time in FIFA 14

## Problem

The Spanish version of FIFA 14 crawled through the splash screen at about 3 FPS. Declining autosave faded back to the logo and eventually showed a second question. This is the game's confirmation that progress will be lost. There was no indication of a save-state failure.

## Investigation and change

A traced second of the load ran about 90,700 iterations of a thread ID, status and ready-queue rotation loop. Guest time advanced by only 6% of wall time under tracing. Charging context switches alone missed this case because the scheduler kept selecting the same thread. GPU synchronization accounted for only a few milliseconds per second.

Applied the syscall costs from PPSSPP `Core/HLE/sceKernelThread.cpp` at `cde820ca` to the guest kernel clock. A normal iteration costs 180 + 1400 + 250 cycles. Zero-length status calls and the two error cases have their own regression coverage. The clock still applies the current PSP CPU frequency. Thread scheduling and the status structure stay unchanged.

## Verification

The two new unit tests failed with zero elapsed cycles before the fix. The build, 358 unit tests and all 18 selected PSP thread cases passed. Reloading a checkpoint during the logo now reached both dialogs at about 30 FPS. Declining autosave, confirming the choice and skipping profile creation led to Quick Match. Osasuna kicked off against Athletic Bilbao and the clock and controlled player advanced after a pass.

## Remaining work

At kickoff the browser sustained only about 17 FPS with instrumentation. The main thread still entered the scheduler around 87,000 times per second. Timing-sensitive titles outside the thread tests need monitoring. The title logo also appeared partially clipped.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
