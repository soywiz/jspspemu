# Give a waiting CPU worker a turn to enqueue a GE list

## Problem

The CPU worker must wait for a list ID from the graphics worker before returning from an enqueue syscall. During a chain of offscreen passes the GE resumed decoding immediately after each draw for up to 8 ms. An enqueue message on its port could wait for that entire chain.

## Investigation

In Killzone Liberation (Europe, UCES00279) a series of 60 palette sprites copies between 32-column strips and the right edge of a 512-column surface. I retried [grouping the independent reads](./2026-12-20-killzone-depth-probe.md) after the depth clear and clipping improvements. Submissions while firing dropped from 13,787 to 6,174 in about 6.15 seconds. Guest vblanks fell from 361 to 161. A 2.23 s CPU probe found 957 ms waiting for enqueues. Yielding unconditionally after draws helped but would also let CPU stores force premature downloads in [Vice City Stories](./2026-12-19-vice-city-ge-resume.md).

I removed the strip grouping code and its experimental test. Even with the scheduling change, grouping produced only 131 vblanks in 3.65 s against 218 without it. A first comparison installed instrumentation before loading the state, which replaces the GE processor. The final comparisons apply the switch after each load.

## Change

The CPU worker sets a shared mailbox flag only while awaiting an enqueue result, clearing it in a finally block. At a render barrier, the GE yields to the port when it sees the flag. All parameters, results and VRAM invalidations still go through their original ordered path. The default 8 ms chain limit still applies without the flag. The mailbox is transient. Deploy the player and both workers together because the shared layout changed.

## Verification

- The new regression first ran a queued continuation before handling the enqueue. It now defers the continuation, resumes afterwards, and checks cleanup when sending fails. The adjacent CPU store test still avoids readback. The build, 517 unit tests, two server checks and 26 PSP graphics and GE cases passed.
- In Chrome with both workers and 4× rendering, loaded slot 4 before each run and held down and fire for about 3.65 s. With the hint off, on, on, off, the player presented 86, 112, 112 and 108 frames. Rates were 26.5 FPS combined without the hint and 30.6 with it. Time inside synchronous enqueues fell from 2,314 to 1,884 ms across the two samples per setting.
- A separate run without the timing hook presented 213 frames in 6.152 s firing, then 154 frames in 5.103 s moving and firing. The latter advanced 305 vblanks, with no synchronous canvas reads. In a seven-second sound sample 325 of 328 callbacks were full, two partial and one empty. All 93 subsequent PCM packets checked were nonzero.
- Saved slot 5 by the ramp and restored it from disk after restarting the player. Moving across the yard and firing gave 237 frames in 8.102 s with 466 vblanks (96% guest speed), then 204 in 6.54 s going back with 392 vblanks. Both runs had zero canvas reads. All 375 and 281 audio callbacks in the respective follow-up windows were full.

## Limits

The game still probes for the optional Memory Stick update `KZL.PRX` on boot. Short slowdowns and audio gaps are possible. This check covers the first chapter between the stairs, door and ramp. Neither later chapters nor multiplayer were tested. Other games that queue work during an active list may see different scheduling.

## Screenshots

Slot 4 with the same 4× renderer, holding fire for 6.15 seconds and then moving down while firing for 5.1 seconds. Both runs end at the ramp with the magazine empty. The simulation and screenshot are sampled at slightly different instants.

![Before, Killzone Liberation at the ramp after firing](./images/2026-12-21-ge-list-enqueue-yield/before.png)

![After, Killzone Liberation at the ramp after firing](./images/2026-12-21-ge-list-enqueue-yield/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
