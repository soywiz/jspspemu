# Measure shared GE list status in Driver 76

## Investigation

Driver 76 polls `sceGeListSync(Peek)` repeatedly between draws. A prototype published the drawing list ID in shared memory and returned Drawing for a matching list while the CPU had no pending VRAM writes or translation change. Completed lists, invalid IDs and calls needing to publish VRAM writes went through the existing worker command. The first prototype passed 665 unit tests and 12 serving checks. Its regression failed against the original code because the query still crossed the message port. The trial code was retired after performance measurement.

## Verification

Replayed slot 4 in isolated Chrome at 1920 × 1088 with xBRZ. Each sample ran the same acceleration and steering input for six seconds after restoring the state. Direct shared peeks cut one sample from roughly 2,400 port queries to 320 and led to roughly four million guest polls. The warmed result was 53.4–53.6 FPS. Periodically sending a port query every 64, 256 or 1,024 peeks yielded 52.2, 53.4 and 53.5 FPS respectively, alongside 81,024–358,400 guest polls. The warmed control reached 53.3 FPS.

A second prototype waited for a shared status change every 64 peeks. A 0.2 ms bound gave 52.2 FPS with 380,070 polls and 314 port queries. A 0.5 ms bound gave 52.0 FPS with 153,088 polls and 310 port queries. The final warmed control reached 53.7 FPS, or 89.5% guest speed. The first control reached 45.3 FPS before warmup, so using it alone would have overstated the effect.

The transport count improved without a sustained guest-speed gain. The public emulator retains the existing command and scheduling behavior. Driver 76 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
