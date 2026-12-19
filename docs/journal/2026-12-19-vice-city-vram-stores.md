# Publish CPU overwrites before resuming the GE

## Problem

Vice City Stories writes commands over small RGB565 targets in VRAM. A four-byte store at 0x04000000 or 0x04044000 downloaded a snapshot before replacing its first word. The GE already tracks overwritten byte ranges to protect CPU writes when the remaining pixels are read.

## Investigation and change

Skipping all store checks could race a running list. Requiring an empty queue still downloaded a snapshot inside FINISH callbacks. In the motorcycle trace the current list had completed, with the next list blocked until the guest returned. Allow consecutive scalar stores after a synchronous check for completed drawing. Invalidate this permission on every outbound request and send the modified intervals with interrupt completion before the GE resumes. A read entirely covered by the current CPU writes can use the shared bytes. Mixed reads still reconcile the remaining GPU data. Keep the stricter idle check for presentation and state capture.

## Verification and risks

- The regression first downloaded on a full overwrite, then exposed an extra sync on reading an overwritten halfword and a download during FINISH. It checks untouched bytes, publication to a queued list, and fallback while the next list is active.
- Build, 284 unit tests, 27 PSP CPU cases in each of the compiled and interpreted runs, and six graphics and memory cases passed.
- Standing at Fort Baxter, the steady trace went from a download per frame to none. A separate 10 s run presented 296 frames. Driving still triggered readbacks on GE fetches near the last row of the target and when restoring it. Two warm input replays averaged 24.7 and 25.0 FPS versus 25.7 and 26.6 before this step. Routes diverged around collisions, so there is no measured driving speedup from this step.
- Any future worker request that can release a blocked list must publish CPU writes first. Reads of partly covered ranges and active lists still take the synchronous path.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
