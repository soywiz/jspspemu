# Reduce GE worker round trips in Crisis Core

## Prompts

> Cuando termines optimiza otros juegos. El siguiente crisis core, luego el resto. Quiero que muevas de carpeta los juegos conforme vayan avanzando de compatibilidad

## Problem

The opening movie ran at 30 FPS. In the first station fight the guest repeatedly moved the stall address of a single list. One profile attributed 236 ms per second to 9,202 stall commands. The renderer submitted roughly 6 MB per frame, but the worker's synchronous port requests consumed a substantial part of the frame budget. Concurrent Deno rendering also affected the transition out of the movie, so I excluded it from combat measurements.

## Change

The GE worker offers a shared word for the next stall address while decoding the previous segment. A compare-and-exchange delivers the next update or leaves it on the ordered port. The client always waits for the real status. Changing the list, publishing CPU writes, changing VRAM translation or sending other messages breaks the chain. Polling is bounded and returns to event processing after a millisecond of consecutive updates or a render barrier.

PPSSPP's `sceGeListUpdateStallAddr` advances the GE promptly after updating the stall. Jpcsp validates the list ID and updates the address under synchronization. I kept individual updates and errors, including a list reaching END while the CPU is producing the next segment.

## Verification

- The shared-stall test failed before implementation. Added checks for stale and duplicate sequences, completion during a burst, VRAM and message ordering. Build, 293 unit tests, isolated server test and 15 PSP GE queue, interrupt and signal cases passed. A first local run also saw a transient MPEG idle timer serialization failure that did not recur in the subsequent runs.
- At 2× in the browser with both workers, the same 23-second interval of guest time during the first battle averaged 25.57 FPS before and 29.40 FPS after. Enemy movement and button timing can vary. Shorter polling reached 28.22 FPS. A separate instrumented run measured 53 ms per second for 11,296 stall updates.
- The 48-second sample including cold code and movement after restoring the local test slot averaged 29.06 FPS and 99.52% guest speed. Short drops remain. Tight polling can increase power use and contention on machines with fewer cores. The check covered the train, station and first fight only.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
