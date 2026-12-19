# Save while a PSP thread stays runnable

## Problem

MediEvil: Resurrection could save at the menu and during the movie but repeatedly timed out in Dan's Crypt, including in the pause menu. Retrying for five seconds always found one to six outstanding microtask callbacks. No host work, render or freeze was active during those attempts.

## Investigation and change

A long-running thread queues its next slice before yielding. The snapshot code only paused guest dispatch while waiting for a render or after the queue was already empty. That made even a two-instruction loop impossible to save.

Use the existing snapshot pause while draining callbacks too. Queued completions still run, and dispatch resumes if host work can depend on a guest timer or the GE needs guest progress. Keep the existing timeout, network guard and worker idle check. The pause lives outside the serialized state.

## Verification

- The new runnable-loop test hit the busy timeout after 5.03 seconds before the change. It now saves, sees guest progress, restores the exact preemption count and observes the thread running again.
- Build, 314 unit tests, server checks and 21 GE callback, queue and signal tests passed.
- Restored the introductory movie from isolated slot 2, saved during the gargoyle scene to slot 3, then saved in the playable crypt to slot 4. The queue went from six callbacks to zero with dispatch paused. Walked toward the next room, reloaded the page, loaded slot 4 and walked again.
- A dark rectangle behind the top-left HUD was visible immediately on restore and gone on the next observation. This change only addresses scheduling. It does not change display replay or the state format.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
