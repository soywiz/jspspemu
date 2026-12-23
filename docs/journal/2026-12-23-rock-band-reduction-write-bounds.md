# Bounded GE writes for Rock Band's filtered reductions

## Problem

The source capture already accounted for the wrapped last row. The dependency check still assigned the full 272-row surface to every sprite on the narrow RGBA8888 target. A validated reduction only wrote its integer destination rectangle. The false overlap between these writes and the wrapped tap caused repeated submissions.

## Change and verification

Record the bottom extent of an exact filtered reduction when its right edge is within the destination pitch. Keep one row of margin and apply the GE scissor bounds. Sprites that can wrap across the pitch keep the full range. The existing independent depth range remains in effect.

Before the change, two sprites whose reads and writes were disjoint submitted separately. They now submit together. A sprite exceeding the 256-pixel pitch still requires two submissions. Build, 657 unit tests, 12 player/server tests and 19 PSP graphics cases passed.

At 4× in Chrome, a nine-second Quick Play run of I Was Wrong averaged 57.8 FPS at 98.1% guest speed and scored 576 points. A separate 14.5-second replay of the same state averaged 59.7 FPS at full guest speed. The Controls tutorial ran at 60 FPS over nine seconds from the original 0.9 FPS state. A trace recorded 1,894 command submissions over 91 presentations, down from 3,174 over 93 before bounding the writes.

Moved the ISO to `ingame` and rechecked all 29 destinations in the original batch. Other songs, venues and complete audio playback remain unverified. No visual difference is intended.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
