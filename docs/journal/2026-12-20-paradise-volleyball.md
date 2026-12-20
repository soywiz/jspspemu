# Verify the first volleyball match in Dead or Alive Paradise

## Question

The [dialogue measurements](2026-12-20-paradise-vector-minmax.md) do not cover the sport itself. Test play and save restoration before reclassifying the European release.

## Checks

The production build resumed the previously blocked third slot, completed the shop and pool tutorial, reached the evening match and played the opening point. Saved a separate fourth slot at 0–0. The stationary view alone could be misleading because the game waits for a serve. With input after a second restore, the scoreboard progressed to 0–1, 0–2 and 0–3.

- At 2× with no input, guest seconds 524–544 averaged 29.91 FPS before the vector change and 29.90 FPS after it. Both already reached the cap. The same 14 frame checksums matched through presentation 600.
- During the input run, guest seconds 545–563 averaged 29.65 FPS at 98.78% speed over 17 host seconds, including one second around 26 FPS. The final 15 seconds of the run averaged 29.90 FPS at 99.96% speed.

## Outcome

Moved the local disc from `3. slow-and-visual-artifacts` to `ingame` after confirming the [mesh correction](2026-12-20-paradise-antialias-lines.md) and [audio fix](2026-12-20-paradise-atrac-offsets.md). This covers the opening day and the first points. Other activities, later days and an entire match remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
