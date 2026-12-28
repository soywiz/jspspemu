# Measure synchronous Wasm module compilation after a cold restore

## Investigation

The dedicated Wasm backend already emits module bytes on the CPU worker. It submits these bytes to the browser's asynchronous compiler and interprets guest instructions when the required block is unavailable. This trial replaced the asynchronous compilation step with synchronous module construction to see whether earlier installation offsets the host time spent compiling.

## Results

- In an 8,192-entry headless workload, all synchronous and asynchronous builds produced the same guest result. The builds installed their blocks in 228–242 ms with asynchronous compilation and 226–263 ms with synchronous compilation in alternating samples.
- At 4× in Chrome, replayed the same 120 guest vblanks after restoring the Dan's Crypt checkpoint. With batches of 128 blocks, the asynchronous build took 2.46–2.50 seconds across two cold replays and the synchronous build took 2.47–2.57 seconds. The first vblank took 200–206 ms and 207–210 ms respectively. The synchronous build spent 66–70 ms submitting and compiling modules on the CPU worker versus 30–31 ms for asynchronous submissions.
- Synchronous batches of 32 and 16 blocks took 2.55–2.58 seconds on the same cold segment. Smaller batches spent 111–151 ms submitting and compiling modules. All measurements used normal speed and reported zero generated JavaScript regions.
- A separate trial reused the end address of a pending Wasm block to avoid some overlapping region scans. The instrumented workers decoded fewer regions, but the comparable cold runs still took around 2.54–2.56 seconds. A baseline sample with a mismatched presentation count was excluded from that comparison.

The tests did not show a reproducible reduction in cold pauses. The tested variants stayed outside the release build.

## Execution metadata

- Date 2026-12-28
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
