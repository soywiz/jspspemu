# Cover a delayed second audio packet during movie startup

## Problem

After [fixing the gap between clips](2026-12-20-ratatouille-clip-transitions.md), the first Spanish Ratatouille movie could still run out of sound just after playback started. Two cold Chrome runs had 1,386 and 1,428 unfilled stereo frames inside the first clip. Exclude the last partial callback at the end of each clip, where the game actually stops sending samples.

## Findings and change

A 2,048-frame 44.1 kHz packet produced 2,230 output frames at 48 kHz. The next packet arrived 121 ms later. The initial reserve covered two callbacks, so the first short callback lacked 842 frames. Normal playback then delivered a packet every 46 ms.

Keep the two-callback startup reserve in `Audio2Channel`. If a realtime packet spans more than that reserve, allow at most two further callbacks while waiting for a second packet. Its arrival cancels the extra wait immediately. Stopping clears both counters. No PSP deadline, decoder or audio sample is changed.

The first version fixed cold starts but one run still lost 662 frames early in the third clip. Only one whole callback had gone empty between movies, below the old restart threshold. Rebuild the reserve for these long packets after one callback of silence. Leave short effects and ordinary packets on their previous thresholds.

## Verification

- The recorded late delivery failed before the change. The one-empty-callback case also failed before the second adjustment. Additional tests cover normal arrivals and draining an isolated long packet. The build, 499 unit checks, two server checks and 12 PSP audio and MPEG cases passed.
- On the rebuilt player all five logo movies ran. In the first clip the late second packet arrived after 103 and 105 ms in two runs. The sampled 361 callbacks from 7.7 to 15.4 seconds and 610 callbacks from 17 to 30 seconds were full on both active channels with zero dropped frames.
- Created the first native profile and saved three states. Restoring slot 3 from disk brought back the room. Movement presented 91 frames in 3.05 seconds at 4×. Each active channel played 1,505 full callbacks in a 32-second gameplay window without an underrun or a discard. Another cold restore let the player collect the first cheese again.
- Moved the Spanish disc from ingame to perfect for the checked intro and first playable area.

## Risks

For a long isolated packet or a late second delivery, the first sound may start up to two callbacks later (42.7 ms at 48 kHz). Packets that reach the queue on time cancel the extra wait. This check covers the browser output queue, not every later scene or audio device.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
