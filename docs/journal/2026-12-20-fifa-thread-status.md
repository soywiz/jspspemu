# Write PSP thread status directly to the caller's buffer

## Problem

After skipping redundant ready-queue rotations, FIFA 14 still reached only about 89% speed at kickoff. Every status poll allocated a structure, a temporary 108-byte buffer, name arrays and extra stream views. The normal case then copied the whole record to guest memory.

## Change

Write the fields through exit status in order using the existing little-endian stream. Zero the remaining requested bytes, including any SDK extension. Only a request shorter than the populated 84-byte prefix needs scratch space to handle a field split at an arbitrary byte. A caller requesting 104 bytes on a newer SDK still receives 108 in the leading size field.

## Verification

The allocation regression caught the old scratch allocation. It also checks offsets, name padding, zero fields, short prefixes and guard bytes for both SDK layouts. The build, 360 unit tests and 53 PSP thread, callback and scheduler tests passed.

From the same test slot 3, the warmed kickoff held 30 FPS at full guest speed, up from 26–27 FPS. The first pass dipped to 20–22 FPS. The next 11 seconds of play averaged 29.02 FPS at 96.85% speed, with individual samples as low as 25.5 FPS. Input, player selection, the minimap and game clock advanced.

## Remaining risks

Timing depends on the scene and host. One uninstrumented cold launch stopped during the intro. A second cold launch with instrumentation reached the title screen, including the same stretched logo seen after a restore. The timing change does not address the graphics problem.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
