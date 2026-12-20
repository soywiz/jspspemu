# Select the requested ATRAC language from the MPEG packets

## Problem

Prince of Persia Revelations (Europe) reached *Nueva partida* on a fresh boot but stayed black after selecting *Normal*. A state saved on that screen reproduced the same problem. The [clock change](2026-12-20-revelations-clock.md) shortened the preceding waits. It could not unblock the movie because the guest was already running at real time.

## Investigation

The PSMF stream table listed AVC 0 and ATRAC 0. In the first 128 sectors the ring contained 18 private packets **for each** of channels 0 through 4. The Spanish game registered ATRAC 2 and polled it about 60 times a second. Every request returned `0x80618001` before the reader could look at the packets. One video unit was already waiting, so the ring filled and the movie never started.

[PPSSPP selects the registered audio channel](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceMpeg.cpp#L1790). [Jpcsp distinguishes private substreams by channel](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L231). Falling back to channel 0 would choose the wrong language. Counting every unlisted registration as a consumer could stall video playback when a game registers audio it never reads.

## Change

The header still determines which idle readers hold sectors. The first request for an unlisted channel starts its reader at the oldest retained sector, since earlier sectors may have been reused. The existing demultiplexer checks the private packet ID and skips unrelated packets. A missing channel still returns the no-data result. Flushing recreates the readers and resets demand.

## Visual comparison

Both captures use the same pre-fix state from slot 4, the same 2× renderer and presentation 900 after restore, about 15 seconds into the run. The game redraws black on the old build. The new build shows the opening chase.

| Before | After |
| --- | --- |
| ![Black screen while the game waits for channel 2](images/2026-12-20-revelations-audio/before.png) | ![The chase visible in the opening movie](images/2026-12-20-revelations-audio/after.png) |

## Verification

The synthetic test first reproduced the no-data error with packets for channels 0 and 2. It also checks a one-sector wrap, a missing channel, and release of the final sector after consuming channel 2. The build, 351 unit tests and all 35 enabled MPEG and PSMF player cases passed.

A cold boot through *Normal* and the old slot 4 both played the movie. The trace showed roughly 30 AVC and 21–22 ATRAC decode calls per second. After letting the full 203-second movie run from slot 4, I saved and restored slot 5 in the ship battle. Attacking advanced the sword tutorial to blocking. The battle still ran around 20–26 FPS in the instrumented build. Other languages and later campaign movies remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
