# Read barriers for filtered 4× framebuffer tiles

## Problem

The framebuffer capture for a filtered 2:1 sprite already limited its reads, but the GE still checked the entire 512-row texture against pending draws. In a song trace, 1,536 of 1,631 submissions came from the PRIM texture barrier, dominated by false overlap with the scratch framebuffer.

## Change and verification

For a validated 4× RGBA8888 tile, check the source prefix including the lower bilinear margin. Include the wrapped last row separately when the top edge reaches it. Use the same footprint during texture capture and preserve the required last row if capture falls back to RAM. Keep these filtered tiles outside the existing reordering path.

The regression failed before the change when a tile in the middle waited for a draw outside its source rows. It now avoids that wait, still waits for the lower margin and still checks the last row for a top tile. Build, 656 unit tests, 12 player/server tests and 19 PSP graphics cases passed.

A 51-frame Chrome trace at 4× observed 721 repeated mid-list submissions to the reduction path. The earlier capture found 1,416 of those submissions over 47 frames. I Was Wrong averaged 37.3 FPS over nine seconds at 98.2% emulated speed. The reduced GE barriers still leave many WebGPU submissions because the two independent targets alternate. No visual difference is intended.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
