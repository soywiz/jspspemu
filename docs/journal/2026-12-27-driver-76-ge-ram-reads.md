# Read GE commands directly from the shared RAM bus

## Investigation

Driver 76 decoded 10.77 million GE commands in a 117-frame 4× sample. This included about 630,000 sublist calls and the same number of returns, 861,000 world matrix values, and 249,000 bounding-box commands. Reusing the sublist stack entries matched the warmed controls at 35.1–35.2 FPS. A separate memory-range check before the render-target query reached 35.7–35.8 FPS in those trials. The two renderer experiments were left out.

The CPU worker had the data cache disabled while the separate GE memory instance retained its default cache setting. The earlier coherent-memory guard therefore could never select a direct fetch in this worker. A direct load based on that guard would also need to preserve the bus view when the cache is enabled.

## Change

Resolve a GE command in main RAM by checking the two tag slots for its cache line. Read the shared backing bytes when a cache shadow exists and RAM otherwise. The existing VRAM hazard and mirrored-address paths still handle fetches outside canonical RAM.

## Verification

- The new regression checks both ways of a shared cache set and verifies the visible word after a CPU writeback. It failed before the patch because all three GE reads fell through to the generic CPU load. Build, 665 unit tests, 12 serving tests and five PSP cache, GE context, EDRAM, callback and queue cases passed.
- Three alternating Node microbenchmarks ran 10.49 million command reads per sample over a shared RAM buffer with dirty cache lines. The generic read took 111.2–111.8 ms and the specialized read 106.3–107.6 ms. Both paths produced the same checksum.
- An initial browser prototype measured 48–51 FPS against 44–45 FPS controls. The final implementation's alternating 4× drive from slot 4 leveled at 53.4–53.5 FPS after warmup, alongside controls at 53.4–53.6 FPS. The change reduces isolated command-fetch cost. The full game replay did not establish a sustained FPS gain. Driver 76 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
