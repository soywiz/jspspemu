# Measure depth map waits at GE list boundaries

## Investigation

The [mapped-depth path](2026-12-27-logan-depth-prefetch.md) still made about one synchronous depth download per presented training frame at 4×. Two temporary browser probes extended the existing map wait. One waited during a stalled GE list. The other waited for a matching mapped halfword while a list was active. Both probes retained the original rendering and VRAM data.

The stalled-list variant left the download rate around one per frame and matched the warmed-up control at approximately 53 FPS. The active-list variant reduced the rate from about 1.0 to 0.27 downloads per presentation. It spent 1.15–1.23 ms per presentation in the canvas read, compared with up to 6.42 ms in the control. Throughput rose from 52.5 FPS in the warmed-up control to 54.1–54.2 FPS. The CPU still waited on the GPU for the mapped values. This did not justify broadening the production wait to active lists. Both diagnostic changes were discarded.

## Campaign baseline

Started the story on Normal and entered the first ship fight in episode one, “Pirates of Somalia.” The introduction and loading screen advanced. The turret aim responded, and firing produced visible muzzle flashes and tracer rounds. Saved the active fight in slot 5 of the isolated Chrome profile. The older training replay remains in slot 4.

| Render scale | Presented FPS with firing and aim movement | Guest speed |
| --- | ---: | ---: |
| 4× | 29.1 and 29.2 | 48.6% and 48.7% |
| 2× | 45.2 | 75.1% |
| 1× | 45.2 | 75.5% |

These are six-second replays from the same save with the same guest input sequence, using the shipped settings and xBRZ. A manually aimed and fired pass measured 30.9 FPS and 51.7% guest speed at 4×. The title remains in `5. slow`. The slowdown in the first fight is substantially larger than in the training room.

The campaign GE profile spent 1.13 seconds of a 3.6-second sample in canvas `getImageData`. The calls traced back to synchronous depth halfword probes. The 100-frame follow-up trace staged a map for each of the 198 depth submissions. The synchronous reads still happened because the CPU asked for the current snapshot before its map completed.

The temporary active-list wait removed every synchronous canvas read in two combat replays. The controls spent 11.75–11.85 ms per frame in those reads. Both paths still presented about 29 FPS at approximately 49% guest speed. Waiting on the mapped GPU data absorbed the time removed from canvas readback. The next measurement needs to time the GPU commands preceding the read.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
