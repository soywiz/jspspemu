# Show Coded Arms movies between GE clears

## Problem

The European disc appeared to hang on a black screen until its roughly one-minute introduction ended. The decoder had already written hundreds of distinct colors to alternating 480×272 pictures with a 512-pixel pitch at 0x04000000 and 0x04088000. The title eventually appeared. Neither a missing file nor a stalled decoder explained the blank intro.

## Investigation

A trace across both workers showed that a GE color and depth clear (CLEAR 0x701) was queued at the first stall. AVC then wrote 272 rows, which the next stall or vblank delivered to the renderer. The GE submitted the older clear together with three subsequent depth-only clears (0x401). This wiped out the picture. The clean scanout flag was correct for the resulting black image.

PPSSPP notifies its GPU immediately after writing a movie image in Core/HLE/sceMpeg.cpp via PerformWriteFormattedFromMemory. A browser experiment submitting the older batch before copying the decoded rows restored motion here.

## Change and risk

The common AVC and PSMF picture writer now submits queued render target writes before replacing VRAM rows. This preserves existing visible-row invalidation and pitch padding. Ordinary RAM pictures do not trigger this path. Splitting work at this point may add a submission for movies with queued graphics, without waiting for the entire stalled list.

## Verification

- A queued clear regression got 0 instead of 0xff030201 before the fix. It also checks that decoding into system RAM leaves the clear queued.
- Cold browser boot at 2× showed 133 picture changes and 128 distinct samples in 4.6 seconds, with no repeating two-frame sequence. The title, subtitled story and name entry all appeared.
- Entered training through Single Player and moved to the shutter. There were 78 presentations in 3.903 seconds and 234 vblanks. The guest advanced 3.907 seconds. Later battles and floor grates still need coverage.
- Build, 453 unit checks, server check, 59 PSP display, GE, MPEG and PSMF checks and six media checkpoint tests passed.

## Screenshots

Cold boot with no input. Both samples were taken during the opening movie, approximately 11 seconds after selecting the disc plus browser capture overhead. The old build showed black for the entire movie.

![Before, Coded Arms opening movie](./images/2026-12-20-coded-arms-video-clear/before.png)

![After, Coded Arms opening movie](./images/2026-12-20-coded-arms-video-clear/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> y el coded arms no arranca

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
