# Show the saved display when restoring a multi-pass game

## Problem

Loading the same playable MediEvil save repeatedly produced a black rectangle behind the health meter until the first live frame. The GE trace showed a 64×64 target at `0x04154000` cleared with a 63×63 sprite. At 2×, the artifact extended 126 pixels along both axes.

## Investigation and change

The normal renderer switches targets in the middle of a submission. The debug redraw path replays all batches into a single surface. Using that path for the first image after a restore also painted the temporary clear over the visible scene. Waiting for the next presentation hid the problem, which is why a capture a few frames later looked correct.

The save operation already flushes VRAM. Pass the restored display registers to the renderer when loading, use the active buffer before any latched swap and upload it into the scratch surface without writing stencil. Keep the saved transfer and vertex state for later inspection. If the screen has no supported VRAM buffer, preserve the replay fallback. No additional image or new field is required on disk.

## Verification

- Before the change the two regressions failed on the missing screen address and the skipped preview upload. They now check the restored address, pitch, scaling, isolated destination, single upload and replay fallback.
- Build, 315 unit tests, server checks, 12 PSP graphics tests and five standalone WebGPU restore tests passed.
- Loaded the original slot 4 after a page reload and walked through the doorway. The initial display uses PSP pixels at native resolution. New frames resume the configured 2× rendering. RAM displays, unusual strides and mirrored addresses retain the previous fallback.

## Visual comparison

Both captures are from the restore call itself, before advancing the guest, using the same isolated slot and 2× settings. The saved front buffer contains the pose that was visible at save time. The previous replay could show a later pose from the back buffer.

### Before

![Black rectangle behind the health meter on replay](images/2026-12-19-medievil-restore-display/before.png)

### After

![The saved wall and health meter are both visible immediately](images/2026-12-19-medievil-restore-display/after.png)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
