# Bound browser idle waits after CPU-heavy loading

## Problem

Prince of Persia Revelations (Europe) displayed *Cargando* for long periods on a fresh boot. During loading, the busy CPU ran up to 5.7 seconds of guest code per wall second. The first idle timer then waited for the entire accumulated lead. The apparent freeze also occurred before any state had been loaded.

## Change

Limit the correction for an ahead-of-host clock to 100 ms when entering browser idle. Preserve shorter leads, the existing 32 ms late-host recovery bound, all guest cycles and the full remaining delay to the next PSP event. Headless clocks without host pacing are unchanged.

[PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceDisplay.cpp#L121) also limits wall-clock recovery after a loading or pause discontinuity, in its case for lag. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Clock.java#L54) adjusts the host-time origin across pauses. Clamping guest progress itself would have changed the order of pending device events. Removing all lead would have discarded normal CPU work between waits.

## Verification

A deterministic clock test simulated 25 PSP seconds in five wall seconds, followed by deadlines 10 and 15 ms away. Before the fix the first timeout requested 20,010 ms. It now requests 110 ms and the next one requests 5 ms. Both fire at their original PSP timestamps. The existing 12 ms early wake and sub-millisecond timing tests still pass. The build, server check, 350 unit tests and 13 PSP display and alarm cases passed.

In one-second browser samples the original run had four intervals of stopped guest time, lasting 4 and 4 seconds before the intro, 20 seconds loading the menu and 22 seconds loading the campaign. The second cold run had no full second of stopped guest time through all four transitions. The menu ran at 30 FPS. CPU-heavy loading can still produce more than 60 presentations per second. The next campaign movie stayed black while the game polled for an ATRAC unit on both builds, which needs separate investigation.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
