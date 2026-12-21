# Pack contiguous nonzero save-state pages together

## Problem

After eliminating the duplicate snapshot, serializing a Project DIVA extend state still occupied the worker for roughly 52–74 ms inside the state boundary. The fast memory layout includes large gaps. Reading every word with a separate branch and making private copies of thousands of 4 KiB pages added work while guest audio was paused.

## Change and experiments

`src/emu/persistent_state.ts` checks eight 32-bit words together, including the sign bit, and scans the remainder of a short last page. Consecutive nonzero pages share an offset and length pair. These ranges are views until the final synchronous copy into the independent serialized buffer. The decoder already accepts arbitrary in-bounds lengths. No version bump or guest address assumptions are required.

An initial injected worker probe failed to parse and supplied no measurements. A corrected runtime trial testing eight words together but keeping page copies measured 68, 49 and 62 ms including synchronization. Replacing the intermediate copies with views gave 83, 53 and 43 ms. I kept grouping consecutive pages to also reduce the number of views and metadata records.

## Checks

- The new sparse shared-memory test first found ten separate chunks instead of two. It sets one high bit in a different lane on each page, includes an empty gap and the last word of a 12-byte tail, overwrites every source byte and checks the restored words. Build, 515 unit tests and two server tests passed.
- From the same pre-change slot 2 in Chrome at 4×, reloading and saving three slots twice took 52.79, 44.40, 50.61, 50.20, 47.14 and 66.04 ms from requesting a state boundary to releasing it. Median 50.4 ms, down from 77.9 ms with a single capture and 131.8 ms before both changes. These timings exclude asynchronous persistence.
- During the six saves, one had uninterrupted audio and five had one partially filled output block (83–919 missing samples at 48 kHz). No entirely empty output blocks were observed within 770 ms of those requests. Capturing a state can still interrupt sound briefly.
- After a fresh browser launch the new slot 4 resumed the same song. Timed input reached 6,402 points and an eleven-note combo, with 303 frames and 606 vblanks in 10.101 seconds, no synchronous downloads, and all 422 audio callbacks filled in the nine-second window.

## Limits

The zero-page scan still visits the entire guest memory range. The views depend on encoding remaining synchronous while the emulator is paused. A future encoder running concurrently with guest writes would need a stable copy or equivalent synchronization.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
