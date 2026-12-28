# Measure enqueue latency during WebGPU rendering

## Investigation

After the Wasm matrix change, a Chromium profile of 126 guest vblanks in the 4× Spider-Man 3 combat replay recorded 378 synchronous GE enqueues. The CPU worker waited about 742 ms for their replies. The GE worker spent time uploading draw data, preparing draws and copying register contexts. The earlier conditional scheduling policy ran between draws, after the renderer had already occupied the worker.

The prototype checked for a pending enqueue between groups of batches and let the existing ordered port handler run. It left command decoding and rendering unchanged. A comparison also limited the prototype to one yield per transfer.

## Verification

- The repeated-yield prototype took about 2.10 seconds for the replay, compared with about 2.8–3.0 seconds on the current path. It presented about 105–123 frames including the lead-in, down from 156. The recorded enqueues dropped to 264–300 from 378, so the shorter time did not represent the same rendering workload.
- A follow-up recorded every CPU enqueue result. All requests were accepted. Both paths emitted 126 vblanks in the measured window. The guest requested only 97–100 render-target finishes in the repeated-yield runs, compared with 126 on the current path. This rules out rejected submissions as the cause of the changed workload.
- The single-yield variants kept 378 enqueues and 156 presentations. The captures matched the current implementation. Their warmed timings were similar to the existing path, and the prototype was set aside.

## Other probes

A prototype exposed the GE page ownership table to Wasm and checked it atomically before a direct scalar word load from physical VRAM. It preserved the captures with matching presentation counts. In four alternating launches the cold median increased from 3071 to 3205 ms. The prototype was discarded.

A separate trace compared consecutive packed draw parameter blocks and found no duplicates in 150,645 writes. The follow-up looked for unused fields within each block.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
