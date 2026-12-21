# Give browser RTC polling the same clock as vblank

## Problem

The European Angry Birds mini (NPEZ00232) displayed 389 frames over 7.100 seconds while the PSP received 426 vblanks. The GPU worker spent 1,546 of 1,699 profiling samples idle and the run showed no canvas downloads. The main thread called `sceRtcGetCurrentTick` 448,604 times in another 1.8-second sample. Its loop compared the elapsed tick count with 16,666 microseconds. The browser RTC moved in multiples of 1,000 because it used `Date.now()`, while the display already ran on PSP cycles.

## Investigation

I tried suspending all guest execution during an unstalled list wait. This dropped the number of submitted lists from 176–181 to 151–152 in 3.35 seconds. Polling a shared completion word at scheduler boundaries and shortening execution slices also made things worse. Neither experiment is in the build. With only the timebase switched in a live A/B test the count rose from 170 to 189 in 3.14 seconds, then returned to 169 after switching back.

PPSSPP cde820c uses an initial calendar reading plus emulated microseconds in `Core/HLE/sceRtc.cpp`, and saves that base. Jpcsp 00ac4d6 also delegates the syscall to its RTC tick source. The existing 300-cycle cost already matches PPSSPP.

## Change and risk

In `src/emu/emulator.ts` create the RTC with the kernel clock in both browser and headless modes. Keep controller sampling on its existing timebase. In `src/core/rtc.ts` attach legacy browser states to the PSP clock and derive their initial calendar reading once at load, as those states previously read the host date on every call. New states keep their saved epoch. A game using the RTC as a calendar can now see time pause or rewind with emulation and a newly created save state.

## Verification

- The new browser case failed to observe a 500 µs interval between two HLE calls. The old-state regression first needed a running-game fixture, then reproduced a 0 µs difference instead of 12,345. Both passed after the change, alongside a successful build, 487 total unit tests, two player checks and 23 RTC, display and controller PSP fixtures.
- In the same level at 4× after opening the pre-change slot 1, Chromium displayed 426 frames in 7.100 seconds. The guest advanced 7,104 ms during 7,103 ms of host time. A shot cleared 1-1 with three stars and 32,440 points. The results panel displayed 246 frames in 4.100 seconds. The on-screen counter dipped to 52 during the tower collapse.
- After advancing into 1-2, I saved slot 2 and loaded it from disk on a fresh page. The RTC and display used the same clock object and the saved microsecond epoch matched exactly across the reload. Fine seams in the result panel and the slingshot bands during aiming still need a separate check.

## Screenshots

Level 1-1 before input at 4×. The first shot was taken just after creating slot 1 and the second after restoring it. The birds blink at different moments. The improvement is in frame timing, so the geometry should agree.

![Before, Angry Birds level 1-1 waiting for the first shot at 4×](./images/2026-12-21-angry-birds-rtc/before.png)

![After, Angry Birds level 1-1 waiting for the first shot at 4×](./images/2026-12-21-angry-birds-rtc/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
