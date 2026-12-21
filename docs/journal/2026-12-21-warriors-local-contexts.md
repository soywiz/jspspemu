# Avoid a second GE context copy in The Warriors

## Problem

The Bumper Bash fence in the first tutorial still took about 35 ms per frame at 4×. The CPU profile spent 1,230 of 2,031 samples waiting. The graphics worker already had one 512-word register snapshot per batch but packed about 2,480 of them again for its own renderer. No framebuffer downloads occurred in a 6.1 s sample.

## Change

Local transfers hold each captured register view until the renderer releases the transfer. Draw buffer reset drops the page cursor, so a later frame cannot overwrite those pages. Rendering, tile grouping and UV strip joining read either representation. Serialization materializes the registers alongside resident images so exported displays and inter-worker transfers still have self-contained offsets. Vertex, index and guest texture bytes still need a snapshot because their sources can change.

## Verification

- A 40-batch test first found 81,920 bytes in the local payload and now finds zero. Export restores all 40 independent contexts, including their last words. Also exercised state changes during strip and tile grouping.
- Build, 477 unit tests, both player checks, 55 standalone WebGPU tests and 28 PSP graphics cases passed.
- Loaded the original slot 1, saved to slot 2, then started a fresh Chrome page and restored slot 2. Compared both paths in that one worker at 4× in packed, local, local, packed order. The large transfer shrank from 11.41 to 6.33 MB. Mean preparation times per large submission were 2.76, 2.21, 2.20 and 2.78 ms. The windows presented 95, 94, 96 and 94 frames in 3.5 s each. A separate local run reached 173 in 6.1 s. The copy saving is repeatable but frame rate is still around 27–28 FPS here.

## Risks

Local replay assumes that captured register pages stay immutable after submission. A future page pool will need to account for pending draws and the last frame retained for redraw.

## Screenshots

The Warriors ULES00483, first camera tutorial at 4× in Chrome. The character and pedestrians continue to animate between captures. The sign, fence and overlay should stay the same.

![Before, The Warriors camera tutorial facing the Bumper Bash fence](./images/2026-12-21-warriors-local-contexts/before.png)

![After, The Warriors camera tutorial facing the Bumper Bash fence](./images/2026-12-21-warriors-local-contexts/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
