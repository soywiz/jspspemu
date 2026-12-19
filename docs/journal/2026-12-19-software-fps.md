# Show changed software frames in the player FPS counter

## Problem

After fixing the movie polling loop in Up, the intro played in real time while the player showed 0 FPS, or no number when starting directly from a movie save. The counter only read WebGPU presentations. Movies copied into VRAM by the CPU use the 2D canvas.

## Change

Compare the decoded visible pixels with the last software image. Skip identical canvas uploads and count the changed images. Pitch padding, address swaps and repeated vblanks alone do not count. Invalidate the previous image when clearing, leaving the software display or restoring a state. The host callback and comparison buffer live outside the guest snapshot.

The CPU worker publishes its own count in the shared mailbox. The player adds that to GE presentations. GPU capture still tests the GE count alone. The main-thread player counts software presentations locally.

## Investigation

Counting all vblanks would give 60 FPS. Counting decoder output would give 30. A trace showed about 21.5 source changes and 38.5 repeated copies per second in the game's own DMA calls. The visible changes agreed with the 2D counter. New source choices followed batches of one or two AVC units per audio unit. A diagnostic build synthesizing missing video timestamps at 3,003 ticks, similar to PPSSPP, still produced 21.5 changes per second. Dropped that experiment to preserve the original timestamps.

## Visual comparison

Both captures are from the same test origin at 2×. Load the first chapter's 3D scene in slot 3, then the wedding photo in slot 1. The camera pans slightly between samples. The top right now reports new images in the running movie. The change is in the counter.

### Before · 85188f5e

![Up intro with the wedding photo and a misleading 0 FPS in the player header](images/2026-12-19-software-fps/before.png)

### After

![The same camera pan with 22 FPS in the player header](images/2026-12-19-software-fps/after.png)

## Verification and limits

The regression covers changes to the last visible pixel, pitch padding, repeated frames, an invalid display address, renderer switches, restoration and independent CPU and GE counters. The build, 306 unit tests, server checks and 48 PSP display, video and GE cases passed. The browser displayed 21–22 FPS with split workers and 22 FPS on the main thread. The bundled 3D Studio demo rendered both colored rectangles, and the 3D scene in Up continued counting after switching back. Restored the test origin's worker preference.

Software mode retains one additional 480 × 272 RGBA image per active display and compares visible bytes. Identical images intentionally count once. This does not establish how many distinct frames the original console presents in this movie.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
