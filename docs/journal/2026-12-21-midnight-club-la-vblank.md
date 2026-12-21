# Let the PSP run during an interrupt-submitted GE frame

## Problem

Midnight Club L.A. Remix (ULES01144) submits a whole list about 29 microseconds into the vblank interrupt. Its main thread waits for that draw immediately afterwards. The game keeps the same display address. In the split-worker player that wait stopped the whole guest scheduler, including the next vblank, until the host GE returned. The previous GPU optimizations removed most readbacks but the race still advanced about two seconds in five seconds of real time.

## Investigation

- Traced interrupt 30, subhandler 15 and the draw wait. Both the menu and the race used a single ordinary enqueue with zero stall address per rendered frame. The identity of the interrupted thread varied. Using the thread's own interrupt flag missed submissions because the handler can use another CPU state.
- [PPSSPP's display code](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceDisplay.cpp#L1316) describes the no-flip path. Its compatibility file also selects 30 FPS pacing for both Midnight Club games. Experimentally extending completion past the next vblank improved race speed to 85% but also forced the lighter menu to 30 FPS. [Jpcsp's draw sync](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceGe_user.java#L689) waits on the last list in the calling thread. Letting other threads run during the actual render wait reached real time without an artificial timer.
- The first overlap experiment allowed scanout between render passes. In a two-second trace 50 presentations occurred with a list in Drawing status. With the guard, every one of 55 presentations was idle for 55 submissions.

## Change

Record which successful enqueue ran inside the vblank handler. Use a thread wait for a single, complete, non-head submission since the last draw sync. Keep ordinary, mixed and stall-driven submissions on the existing host wait path. Peeks still read the worker status. Reset the marker with the worker. Continue vblank dispatch during remote rendering and retain the prior image while a draw sync still has outstanding render work. Stalled lists needing guest intervention already leave that wait set.

## Verification

- Both regressions failed before their respective changes. The scheduler case saw a host wait and the scanout case saw one premature presentation. Build, 553 unit tests and six server checks passed. All 50 selected display, GE, callback, signal and timer PSP fixtures passed.
- In Chrome with JavaScript dynarec, both workers, 4× and interpolation off, slot 1 presented 259 frames in 5.000 seconds, with 5.005 seconds of guest time. The previous pass measured 218 frames and 3.636 seconds of guest time.
- In a paired slot 3 run, toggled the previous host-wait behavior for the baseline. Held Cross as soon as the state loaded. In five seconds the old path presented 110 frames with 1.836 seconds of guest time. The new path presented 135 with 4.989 seconds of guest time. A separate drive presented 134 frames and advanced 4.969 seconds. Its 235 sampled audio callbacks were complete.
- Saved the race in slot 4, reloaded the page, booted the ISO and restored slot 4. The race continued.

## Limits

This affects the split GE worker. The game can still miss a refresh on slower hardware. Some depth reads on the road still require full downloads. Mark the game in-game based on a playable quick race. A complete playthrough, every map and stable 30 FPS remain unverified.

## Screenshots

Quick race from slot 3 with Cross held. The captures were requested 4.75 seconds after input in both cases. The different positions, race timers and speeds reflect how much emulated time elapsed. The radio track can differ on restore.

![Before, Midnight Club L.A. Remix accelerating on the starting straight](./images/2026-12-21-midnight-club-la-vblank/before.png)

![After, Midnight Club L.A. Remix accelerating on the starting straight](./images/2026-12-21-midnight-club-la-vblank/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
