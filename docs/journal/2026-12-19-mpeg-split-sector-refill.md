# Release copied MPEG sectors when a track needs more input

## Problem

The European release of Patapon rendered the parchment at 30 FPS indefinitely. The game had supplied 4,320 of 4,321 declared sectors. Both readers needed data, but eight sectors still appeared occupied and the guest called RingbufferPut with a zero request about 60 times a second. Neither Start nor moving the cursor could dismiss that picture.

## Investigation and change

The missing sector contains audio. Inferring EOF from a short write or a zero request could truncate valid movies. PPSSPP derives availability from the media engine's remaining capacity and Jpcsp accounts for the pending packets of individual streams. Our demuxer copies packets and retains the partial payload and any incomplete header across reads. When a track reaches the write cursor, release that track's claim on those copies. Keep the oldest active track as the limit and prevent late delivery of a split unit from moving the cursor backwards.

## Verification and limits

A one-sector regression originally returned zero free packets instead of one. It now waits for both tracks, overwrites the ring with the second part of a split AVC delimiter and retrieves the original slice intact. The browser comparison used the same saved frame and input sequence. The old build never showed a usable quill. The production build allowed signing, played the Pon tutorial and loaded Patapons Come Home. It rejected mistimed beats and accepted the matching sequence at 30 FPS. Moved the local ISO from `0. no-boot` to `ingame`. Later missions and the precise hardware release timing for other interleavings remain unverified.

The build, 295 unit tests, 35 PSP MPEG and PSMF Player tests and five standalone media state tests passed.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
