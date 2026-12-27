# Feed the browser location to the PSP GPS receiver

## Problem

Go!Explore could browse disc maps after USB GPS emulation was added. The receiver stayed in the activating state because it had no host location source.

## Change

When a game opens its GPS receiver, the browser player starts a [Geolocation watch](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition) in the foreground. The browser handles permission. The player pauses the watch in the launcher or when the page is hidden and clears it when the receiver or game closes. Session tokens discard replies from previous watches. Save states restore the receiver mode and request a fresh fix from the host.

The host bridge feeds either CPU execution path. The HLE writes the PSP GPS record with UTC fix time, latitude, longitude, and optional altitude, speed and heading. Speed is converted from meters per second to kilometers per hour. The receiver returns the searching state when a fix is unavailable. The browser supplies no satellite list. The record layout follows [the PPSSPP GPS header](https://github.com/hrydgard/ppsspp/blob/ad1b50cf6af7881dfd97d56212a1c3df37534ad7/Core/HLE/sceUsbGps.h).

## Verification

- The host-fix regression failed when the GPS open call did not request a sample. After the change, it verified PSP record fields, no-fix recovery, and old-token rejection across close and reopen. A second test verified that restoring a save state requests a fresh host fix.
- All 711 unit cases and 12 isolated-server cases passed. The browser build succeeded.
- In Chrome with separate CPU and GE workers at 4×, the Spanish Go!Explore disc fixed on a simulated position in Barcelona and centered there with Start. It received a second simulated position in Valencia on return from the launcher and centered there as well. While the launcher was open, the CPU worker held no current fix and did not receive the intervening location change.
- The browser test also verified an unavailable position followed by recovery, and permission denied while the map remained interactive. Test coordinates came from the browser's developer emulation, and live device movement was outside this verification.
- In Chrome's main-thread execution mode, Go!Explore also received a simulated fix and released it on return to the launcher.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
