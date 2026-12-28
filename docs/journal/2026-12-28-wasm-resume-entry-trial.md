# Measure Wasm return and resume entries in MediEvil

## Investigation

The Wasm compiler already emits entries after some delayed calls, including a return to the caller at PC + 8. The region analyzer can cut that continuation into a separate region, for example when it sees a call to an import stub. A standalone syscall ends the scan at the syscall, even though its sequential resume address is PC + 4. A syscall in a JR delay slot resumes at the captured register target. That target can vary by invocation and must be resolved at runtime.

Tested three changes in isolated Chrome bundles using the same Dan's Crypt savestate, 4× rendering with WebGPU and xBRZ textures, the dedicated Wasm backend and the same movement input. Each variant ran two cold restores and two warm restores in reversed order. Each measured 120 guest vblanks after restore, with 118 presentations and zero generated JavaScript regions.

| Variant | Cold window | Longest cold interval | Warm window |
| --- | ---: | ---: | ---: |
| Existing region boundaries | 2.350–2.373 s | 152–156 ms | 2.024–2.039 s |
| Keep continuations after calls in the region | 2.430–2.454 s | 143–157 ms | 2.115–2.120 s |
| Add a resume entry after standalone syscalls | 2.407–2.436 s | 142–160 ms | 2.100–2.135 s |
| Apply both changes | 2.434–2.478 s | 149–154 ms | 2.106–2.140 s |

The longest intervals overlapped. All three prototypes increased elapsed time over the full cold window in both repeats. The experiment leaves the existing boundaries in place. Scanning beyond a standalone syscall can also encounter bytes that the guest would never execute, so an independent speculative scan would need to handle decode failures.

## Start the compiler during display restoration

A second prototype sent up to six restored thread PCs to the existing compiler worker while the renderer restored the saved image. The queue preferred runnable threads. An alternative also considered each thread's saved RA if RAM contained a JAL or a JALR writing RA at RA − 8. The analysis and queueing took 0.20–0.38 ms and compilation did not delay the explicit resume. This test included the Graveyard savestate as well as Dan's Crypt.

The time from the first resumed vblank to vblank 120 was 2.165–2.249 s in the Crypt control and 2.215–2.223 s with PC and RA prefetch. In the Graveyard it was 2.306–2.309 s in the control and 2.247–2.263 s with PC and RA prefetch. The Graveyard fast windows coincided with a state load that took 894–948 ms through display restoration, versus 239–255 ms for the control. Elapsed time from the load request through vblank 120 increased from 2.548–2.562 s to 3.158–3.195 s. The PC-only timings overlapped the control after the first vblank in both scenes.

Repeated the Graveyard comparison with three fresh launches per variant and triggered the restore at the same boot vblank. The total times overlapped at 2.715–2.775 s for the control and 2.723–2.799 s with prefetch. After the first vblank, both took 2.268–2.282 s. The longest interval was 222–234 ms for the control and 228–237 ms with prefetch. All runs presented 118 frames with zero generated JavaScript regions and no error dialog. The matched runs did not reproduce the shorter post-load window, so the restore prefetch stays out of the player.

In the control replays, synchronous GE mailbox waits totaled 274–292 ms in the Crypt and 152–153 ms in the Graveyard. CPU region analysis totaled 34 ms and 28 ms, respectively. Region analysis timing excludes interpreted execution, compilation on the other worker and module installation. The GE probe measures blocking replies and excludes asynchronous waits. These totals describe the windows and do not assign a cause to the longest frame interval.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
