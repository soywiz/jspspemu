# Protect the edges of filtered LCD copies at higher render scales

## Problem

Midnight Club L.A. Remix put a thin colored line at the top and bottom of the visible frame in Chrome at 4×. The profile menu copies a 512 × 512 VRAM texture to the display in fifteen upright 32-pixel strips. Source and destination coordinates match across the 480 × 272 LCD. The PSP's native samples are centered on source texels. At higher scales additional host samples near the top and bottom let the bilinear filter pull color from the unused rows. The raw canvas reproduced the line with either native textures or xBRZ.

## Change

Recognize the complete 1:1 LCD sprite copy using the existing grid check. When a higher-resolution draw still samples the native VRAM texture, limit the vertical bilinear taps to the 272 rows the sprites copy. Keep the original texture coordinate scale and the bilinear weights within those rows. This preserves sampling across native texels away from the border and leaves ordinary wrapping sprites outside the condition.

## Verification

- The WebGPU regression copies a resident texture with a deliberately different color outside the visible rows. Its internal green-to-blue boundary still uses the expected bilinear mix. The previous renderer passes that interior assertion and fails on the top edge. All 93 WebGPU edge cases pass with the change, along with all 1,843 unit cases.
- The production build completed. Replayed the same profile menu and Quick Race checkpoint for 140 guest VBlanks in fresh Chrome contexts at 4× with xBRZ. The packaged change removed the discolored edges in both scenes. In the race, the average absolute channel difference between the first two visible rows fell from 25.63 to 0 and the difference between the last two rows fell from 20.36 to 0. The before and after frames show the same starting straight at 0.28 and 0.34 seconds on the race clock. The browser test recorded zero JavaScript dynarec compilations or Wasm failures.
- The [race pacing investigation](2027-01-02-midnight-club-la-chrome-race-pacing.md) documents the separate limit on presented FPS in this title.

## Screenshots

![Before, the Los Angeles starting straight with colored pixels along the upper and lower edges](./images/2027-01-02-midnight-club-la-display-copy-edges/before.png)

![After, the same starting straight with clean upper and lower edges](./images/2027-01-02-midnight-club-la-display-copy-edges/after.png)

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI Codex
- Model — Unavailable (not exposed by runtime)
