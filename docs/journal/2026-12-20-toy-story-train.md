# Verify Toy Story 3 through the first train tutorial

## Problem

The European English and Spanish v2.00 disc was still in `0. no-boot`. The [earlier startup investigation](2026-12-16-retail-startup-regressions.md) had not established whether the first adventure was playable.

## Verification

The production player showed the Spanish autosave warning from a cold start. Confirmed it with Cross and selected Nueva partida, Libro de aventuras and Recreo Oeste. The loading illustration and a brief black transition cleared without intervention. Saved the bedroom introduction in test slot 2, the adventure book in slot 3 and the train sequence in slot 4.

A fresh profiled player restored slot 4. Walked through the carriage, jumped, collected two stars, broke the blocks using Square and climbed onto the roof with Circle. The first minute including restore averaged 29.59 FPS and 98.77% emulated speed. The 55-second window after startup averaged 29.79 FPS at 99.40%. The last 28 graphics reports showed no framebuffer downloads.

## Outcome and limits

Moved the local disc to `ingame`. I could not reproduce a startup fault on this build. This is a browser verification without a code change or new automated test. Later adventures, loading files saved by the game and the English text remain untested.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
