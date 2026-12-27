# Measure direct packed snapshot reads during Split/Second

## Investigation

After leading RGB565 rows began restoring on the GPU, a 4.2-second Airport Terminal replay still encoded about 347,000 buffer-to-buffer copies while restoring color snapshots. Many came from alternating 64-pixel RGB565 and RGBA4444 targets. The snapshots use a 512-pixel packed row pitch. The renderer copies each row of a narrow target into a contiguous staging buffer before expanding the pixels.

An experiment let the restore shader read the packed buffer directly when one GPU snapshot owned the entire requested range. It kept the staged path for a mixture of GPU snapshots and RAM. The experiment presented 18.0 and 18.2 FPS in two 12-second replays at 4×. The published implementation presented 20.0 FPS after reverting the experiment and 23.3 FPS in its first 12-second replay. The direct restore code was discarded.

The range of measured frame rates means the row restore's verified result is removal of the repeated 256-pixel target uploads. Split/Second remains in the slow category. The remaining rendering workload includes frequent passes that change the format or pitch of the same VRAM area and require preserving the bytes from earlier passes.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
