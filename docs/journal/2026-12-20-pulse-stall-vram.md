# Share small CPU writes while the GE encodes a draw in WipEout Pulse

## Problem

The [stall register](2026-12-20-pulse-render-stalls.md) removed the wait for ordinary forward updates during a draw. Near other ships on Moa Therma White, updates carrying a handful of CPU writes to VRAM still blocked for 261 ms per second. Several updates arrived during the same draw.

## Change

The CPU appends up to 15 exact byte ranges in separate shared storage. A single atomic operation publishes the count and the GE word address together. If the GE closes the register first, it reads only the previously committed ranges. The rejected update goes to the ordered port with all its ranges intact. Overflow, a different list, translation changes, release and backward updates also retain their ordered paths.

The GE applies the ranges when the draw finishes, before resuming command fetch, or before an intervening list request. This preserves holes between writes and avoids sharing the context buffer with the producer.

## Investigation

Sending ranges only before drawing measured 28.49 FPS in the pack. Allowing one set per barrier reached 29.76 FPS. Batching several sets during drawing reached 35.80 FPS. Supporting writes both before and during the draw measured 39.35 FPS. The integrated version limited batching to drawing and reached 39.24 FPS, so the extra shared protocol for regular stalls was dropped.

## Verification

Three regression cases failed on the old implementation. They cover merged updates, gaps, overflow, the highest aligned address, context traffic, release, closure and independent draws. The build, 324 unit tests, server checks and 21 PSP GE queue, interrupt and signal cases passed.

At 2×, accelerating from test slot 4 during guest seconds 71–81 measured 30.70 FPS on `3727d40b` and 39.97 FPS after this change. Time in stall commands fell from 307 to 162 ms per second. Ordered stalls carrying writes dropped from 178 to 3 ms per second. In the 74–79 s window with other ships the rate rose from 25.42 to 39.24 FPS. One-second samples have slightly different boundaries across restores.

The third presentations from the same starting grid matched pixel for pixel across both stall optimizations. Animation and vehicle positions diverge in later frames.

| Before both changes | After both changes |
| --- | --- |
| ![The Moa Therma starting grid with all ships, stands and the timer visible](images/2026-12-20-pulse-stall-vram/before.png) | ![The matching grid and HUD with shared stall updates enabled](images/2026-12-20-pulse-stall-vram/after.png) |

A separate 43-second drive through the first turn and onto the loop averaged 45.05 FPS at 99.86% guest speed. The ordinary player displayed 37–48 FPS after the start. Loading slot 5 directly in the turn briefly showed 26 FPS, then 52 FPS. Moved the European and Australian release from the slow folder to ingame. Other tracks and games that reuse the same VRAM bytes during rendering remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
