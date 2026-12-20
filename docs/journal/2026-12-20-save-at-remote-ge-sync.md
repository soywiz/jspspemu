# Catch the worker GE between consecutive draws during a save

## Problem

The house in Silent Hill Origins presented 47 frames in 5.109 seconds at 4×. The game waited in sceGeDrawSync in every one of 182 CPU worker samples. On the graphics worker the list was usually rendering or waiting for the FINISH interrupt. Idle intervals occurred just before the next enqueue. Retrying a failed snapshot every 16 ms could miss all of them for five seconds.

## Change

When preparing a save fails, let a remote GE with outstanding sync requests wake the retry as its final waiter completes. This puts the native promise continuation ahead of the next guest dispatch while the usual scheduler pause still drains deferred callbacks. A 250 ms fallback keeps the deadline reachable for lists waiting on guest progress, and closing the port releases the listener. Local rendering, restores and games with no pending GE waits keep the original retry. No change to the serialized format.

## Checks and limitations

- The initial regression failed when the second capture missed the idle window. A timer-only mock incorrectly counted time spent draining callbacks as resumed guest execution. Replaced it with a real runnable thread and checked that it executes only after capture. A second test verifies reply ordering in GeListClient.
- Build, 442 unit tests, server checks and 11 PSP GE queue, interrupt, callback and display list cases passed.
- In the running Chrome window four read-only probes obtained idle state after 56–132 ms. An initial live experiment without waiting for the next completion on back-to-back probes needed 29 tries on the second probe. A session-only wrapper waits for completion before entering the already loaded save boundary. Both follow-up dry runs passed on the first attempt. These checks do not write user slots or prove a complete persistent restore. The committed implementation uses the callback on retries and leaves the first attempt immediate.
- A list permanently stalled by the guest can still time out. Pending media and network safeguards are unchanged.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
