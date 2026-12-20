# Pace interrupt-driven display flips in Puyo Pop Fever

## Problem

The European edition reached 1,171 presentations and 1,172 virtual vblanks in 5.101 wall seconds at the system file prompt. A separate sample measured 8,575 ms of PSP time in 2,202 ms on the host. This ruled out a double-counted FPS display.

## Investigation and change

The game alternates 0x04000000 and 0x04044000 with immediate swaps inside a vblank interrupt. The normal swap wait was inapplicable because a guest interrupt cannot sleep. The scheduler entered idle 4,106 times in that short sample, but early host wakeups let it keep running about 100 ms ahead as the reference time kept shifting. Counting idle entries was misleading.

PPSSPP's Core/HLE/sceDisplay.cpp compares frame time with the host and allows a short correction. Jpcsp's sceDisplay.java tracks the display flip separately from FPS reporting. Reusing the existing movie pacing window at each flip in the running browser brought 8,575 ms down to 2,200 ms of PSP time over a repeat 2,202 ms measurement.

The scheduler now uses the same host clock baseline for successive buffer changes and video frames. The syscall still returns immediately in the interrupt. The host can wait on the next scheduling turn, and the window expires after 100 ms without another flip or decode. Headless clocks without host timing stay unpaced.

## Verification

- Added an immediate interrupt flip regression. It failed before the change because the second flip never caused a host wait.
- Build, 452 unit tests, server check and 50 PSP display, GE and video cases passed.
- A fresh browser boot with the rebuilt workers presented 305 frames over 5.102 s with 305 vblanks on the same prompt.
- Stage 1 with left held had 605 vblanks in 10,104.64 ms on the host. Guest time advanced 10,104.46 ms. The GE worker presented 598 frames over 10.101 s, about 59.2 FPS.

## Remaining risk

The limiter can also affect animated loading screens that keep swapping buffers. A game that renders into one fixed address without swapping still relies on other pacing points.

## Screenshots

Same system data prompt at 2× with No selected. The two stills identify the measurement point. The counters above measure the change in speed.

![Before, Puyo Pop Fever system file prompt](./images/2026-12-20-puyo-interrupt-frame-pacing/before.png)

![After, Puyo Pop Fever system file prompt](./images/2026-12-20-puyo-interrupt-frame-pacing/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> el puyo puyo va acelerado a más fps de los que debería

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
