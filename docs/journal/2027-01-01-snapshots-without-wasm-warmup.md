# Restore snapshots with demand-driven Wasm compilation

## Change

Save only PSP and presentation state in slot files, portable snapshots and the temporary states used when changing execution settings. Remove profile writes and lookups associated with snapshot restores. This also removes the per-dispatch history recorded solely for snapshot export. Legacy files can contain an extra buffer node. The restore consumes it as part of the existing state format and uses the restored guest code for ordinary demand compilation.

The game boot cache remains scoped to normal launches. The restore cancels any in-flight boot warmup before applying the snapshot so the boot profile cannot learn from the restored scene. Reports on warmed restores in earlier journal entries describe snapshot load behavior. The cold benchmark below uses empty browser-local storage and a new worker for each launch.

## Cold verification

Loaded the same legacy MediEvil Graveyard snapshot on Chrome at 4× with native textures and split GE, CPU and compiler workers. Both uninstrumented runs presented 478 frames in 480 guest vblanks at 57.89 and 58.18 FPS. The longest vblank intervals were 233.19 and 193.16 ms, followed by 73–75 ms intervals. A separate traced run produced a 217.14 ms peak. All 408 observed Wasm requests were demand requests, and all three replays reported zero JavaScript recompilations and zero Wasm failures.

An older Silent Hill snapshot with a 190,956-byte embedded profile restored and presented 137 frames. All 369 observed Wasm requests were demand requests. The production build, 1,824 unit tests and 15 server checks passed. Four selected PSP fixtures passed on both Wasm and the interpreter, including the mutex and scheduling cases that differed from their references during the earlier full run.

Before removing snapshot warmup, a scan experiment on the same legacy state compared 128-word controls against 48-, 64- and 96-word demand scans. The 64-word trials measured 231–232 ms peaks against 228–255 ms in the controls. Batching ordinary scalar instructions in the interpreter measured 254–272 ms, against 262–269 ms in its controls. Both experiments ran during a separate integration suite and stayed outside the build. After enabling the V8 CPU sampler, the 268 ms opening interval included about 94 ms in interpreted dispatch and 41 ms in region preparation on the CPU worker, with about 135 ms in compiler work on the other worker. These sampled intervals overlap.

## Execution metadata

- Date 2027-01-01
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
