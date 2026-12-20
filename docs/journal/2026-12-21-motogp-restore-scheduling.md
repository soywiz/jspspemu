# Resume runnable PSP threads after a snapshot captures a pending host callback

## Failure and investigation

A MotoGP snapshot from the 2005 Yamaha selection screen restored at 0 FPS. The last call on user_main was sceGeDrawSync, but the GE was idle and both wait queues were empty. The emulated clock stopped at vblank 2465. A first run with a diagnostic hook lost the workers. I reproduced the freeze without that hook, then bundled 9e2b22f1 separately and confirmed the same saved scheduler time and frozen vblank count before the palette change.

The guest snapshot contained enqueued=true. The callback had since run on the host. A manual experiment clearing the flag and posting a new callback advanced to vblank 2521 within a second.

## Change

The ThreadManager records membership in the live microtask queue in a static WeakSet, as it does for the snapshot pause. The old serialized properties are ignored. A restore no longer suppresses the wakeup or adds a duplicate when a real callback is pending. This leaves scheduling priorities and the guest clock unchanged.

## Checks and limitations

- The busy-loop save test now posts a host event inside prepareDisplaySave. It first failed to advance the restored thread's preemption count. It passes with the fix.
- Build, 467 unit tests, both player/server tests, six media snapshot cases and 21 PSP thread and GE checks passed. The same 21 also passed with the interpreter.
- The unchanged slot 2 advanced from vblank 2820 to 2887 over 1.1 s after restore. The bike rotated and controls worked through to the starting grid. This covers a missing scheduler wakeup. Other pending host operations may need their own restore handling.

## Screenshots

Chrome at 4×, 1.9 s after selecting the original slot 2. The motorcycle remained fixed at the saved angle before the fix. Its rotation resumes after the fix.

![Before, MotoGP Yamaha selection after loading slot 2](./images/2026-12-21-motogp-restore-scheduling/before.png)

![After, MotoGP Yamaha selection after loading slot 2](./images/2026-12-21-motogp-restore-scheduling/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
