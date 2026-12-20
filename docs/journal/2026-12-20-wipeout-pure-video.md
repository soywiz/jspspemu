# Finish the WipEout Pure profile transition

## Problem and investigation

WipEout Pure (Europe) reached its title at 30 FPS, then drew a blank profile menu indefinitely. A cold Spanish boot that played the intro to completion reproduced the same hang as skipping the intro. Restoring the title also reproduced it. Ring polling at about 4,100 calls per second looked suspicious but was normal during other movies. There was no pending profile I/O.

The transition is a separate 24-sector PSMF. The guest submitted all 48 access units but received 47 pictures. It waited for the last picture before calling `sceMpegAvcDecodeStop`. The timing SEI specifies zero output delay. Draining the pending picture on each empty decode unlocked the menu, but doing that unconditionally would break the one-picture delay and final drain measured in the PSP `video/mpeg/decodeend` fixture.

## Change

The PSMF codec reuses its picture timing parser. It asks OpenH264 for the held picture only when no older picture is pending and the stream explicitly requests zero delay. The intra flag and supplemental data then describe the current picture. Streams with a queued picture retain the previous record and normal decode-stop behavior. PPSSPP (cde820ca) reports its media engine's delivered frame and Jpcsp (00ac4d6d) delegates this status to the video codec. The specific drain addresses OpenH264 buffering in this emulator.

## Verification

Loaded the same isolated slot 4 at the title, pressed Start once, and captured presentation 130 with WebGPU at 2×. The fixed run delivered 48 pictures and the game called DecodeStop and closed the clip.

| Before | After |
| --- | --- |
| ![Transition stopped on an empty profile frame](images/2026-12-20-wipeout-pure-video/before.png) | ![Profile menu with Load, New and Delete in Spanish](images/2026-12-20-wipeout-pure-video/after.png) |

The regression failed to obtain the first picture before the fix. It now checks three real access units from the PSP fixture with the delay field cleared, restores the decoder after the first, checks the intra flags and finds no extra picture on drain. The build, 335 unit tests, server check, 35 PSP MPEG and PSMF Player tests and six standalone media tests passed.

The production build created a profile and entered a Vector race at Vineta K with FEISAR. Acceleration reached 179 km/h and a fresh slot 5 restored the starting grid. Racing was still slow, around 20 FPS during acceleration. A state saved after the old decoder already withheld the picture can still be stuck. Use the title or an earlier save for this transition. Streams that change their reordering pattern mid-sequence remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
