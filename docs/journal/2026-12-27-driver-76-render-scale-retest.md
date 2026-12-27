# Retest Driver 76 at 4× and 2× after the Split/Second fixes

## Verification

Chrome loaded the European ISO and restored QA slot 4 at guest time 221.783 seconds. Two initial driving samples at 1920 × 1088 presented 43.5 and 44.6 FPS. The game clock advanced at about 73–75% of wall-clock speed in those samples.

Four shorter replays in a warmed session alternated 4×, 2×, 2× and 4×. Each used the same saved state and controller input. The two 4× runs produced 47.4 and 49.5 FPS, or 79.6–83.2% guest speed. The 2× runs produced 48.4 and 50.2 FPS, or 81.3–84.2% guest speed. Both scales produced approximately 60 presented images per second of guest time. No runtime dialog appeared.

## Investigation notes

- The overlapping results at half the internal width and height show that reducing resolution alone did not restore original speed during this drive. The 4× checkpoint is reproducible and ready for separate CPU and GE profiling.
- Driver 76 remains in `5. slow`.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
