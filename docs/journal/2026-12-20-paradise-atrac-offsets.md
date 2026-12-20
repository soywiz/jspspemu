# Unblock dialogue playback with extended ATRAC3plus FACT headers

## Problem

The camera kept moving after the first few lines of dialogue in Dead or Alive Paradise, but the conversation stopped. Loading the earlier slot 2 led back to the same point. Slot 3 resumed in the wait.

## Investigation

The controller was still being read. All six ATRAC slots were empty. The game retried `sceAtracSetDataAndGetID` about 19 times per second and received `0x80630008` each time. The mono clip has 57 frames of 744 bytes each, with capacity for 116,736 samples. We added the loop origin (2,232) and decoder delay (368) to the 114,170 requested samples, exceeding capacity by 34.

Jpcsp's parser in `sceAtrac3plus.java` (00ac4d6d) uses the last FACT offset, as our parser did. PPSSPP's `Core/Util/AtracTrack.cpp` (cde820ca) distinguishes the two in its RIFF reader. Its newer reader adjusts the extended ATRAC3plus value by 184, which yields the same playback offset here.

## Change

Read playback offset 2,048 from the second FACT word. Reserve the third word for loop positions and normalize them after parsing the chunks. Short headers still share one offset. The corrected sample total is 116,586. The existing limit check still rejects a clip one sample too long.

## Verification and limits

A synthetic half-buffer test reproduced the error, then returned ID 0, 1,680 initial samples and the correct loop bounds. All 332 unit tests, all 20 enabled PSP ATRAC cases and the build passed. With the same slot 3 the next voice started without pressing a button. The conversation reached the first day, island map and sports shop at 30 FPS. No state rewrite was needed. Tracks already open in old saves keep their previously decoded metadata until reopened. I did not compare the PCM waveform to hardware.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
