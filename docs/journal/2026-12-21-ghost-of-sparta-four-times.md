# Ghost of Sparta opening movie and ship combat at 4×

## Problem

The Spanish opening previously decoded to silence. Verify the [ATRAC3+ correction](./2026-12-20-ghost-of-sparta-atrac-tones.md) and [framebuffer row handling](./2026-12-20-ghost-of-sparta-offset-rows.md) through the transition into play and after a cold restart.

## Investigation and verification

- Started the European disc in Chrome with both workers and the default 4× rendering. Selected a new game and normal difficulty. The opening showed 247 distinct sampled frames in 8.207 seconds without alternating stale frames. Listened to Spanish speech, music and effects in the decoded output.
- Channel 7 alone was silent. Sampling only that channel or counting audio callbacks would have been misleading. After restarting the disc and reloading slot 1 mid-movie, all 80 packets sampled on channel 5 had nonzero PCM, peaking at 31,479. There were 187 full output callbacks per channel in four seconds. The image advanced by 133 distinct frames in 4.405 seconds.
- The first L/R sequence left the tutorial visible. Dismissed the prompt with Cross, alternated the shoulder buttons to escape and attacked the enemies on deck. Measured 486 presentations in 8.112 seconds with no synchronous downloads. Loading slot 3 after restarting and repeating the fight produced a 15-hit combo, 480 presentations in 8.100 seconds, 486 vblanks, 8.102 seconds of guest time and 376 full audio callbacks on each active channel.

## Result and limits

Moved the local disc from ingame to perfect for the opening and first fight. No source changes were necessary. The optional arena and costume files were absent. This check covers the base game through the first group on deck. Later encounters and optional content remain untested.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> puede ser que en el ghost of sparta el video del inicio no tenga sonido?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
