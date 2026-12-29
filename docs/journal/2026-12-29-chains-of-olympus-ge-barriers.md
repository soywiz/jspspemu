# Trace Chains of Olympus menu render barriers in Safari

## Investigation

The earlier list-sync trace measured the interval between the CPU posting a request and the GE worker entering its message handler. A shared completion register removed that request from the common path. A first prototype using `Atomics.waitAsync` left the main guest thread waiting and presented zero frames in its six-second sample. A second prototype used an explicit GE completion message and finished the same waits successfully.

A menu checkpoint was saved in slot 3 of a dedicated Safari session and restored in both runs at 4× with the Wasm CPU. The ordered path presented 155 images in 6.03 seconds (25.7 FPS) and spent 4.78 seconds in the main thread's `sceGeListSync` waits. The shared path presented 150 images in 6.14 seconds (24.4 FPS) and spent 4.81 seconds in those waits. It received 148 explicit list completions and issued zero ordered list-sync requests during the sample. Both runs generated zero JavaScript regions and reported zero Wasm compilation failures. The shared protocol prototypes were dropped.

An instrumented replay traced the first 27 complete lists. The median time from enqueue to completion was 29.24 ms. Enqueue to the first render barrier took a median 18.86 ms. Each list crossed a median of 11 mid-list render barriers, and the final FINISH took a median 0.56 ms to complete. These measurements include host task scheduling and GE work. The previous request-latency measurement therefore cannot identify message delivery itself as the bottleneck. A separate GPU error creating a WebGPU command encoder was also observed after extended testing.

A later three-run check in headless WebKit started ready lists directly after the worker acknowledged enqueue. The middle run delivered 252 images in 6.10 seconds. The two surrounding controls delivered 255 in 6.09 seconds and 244 in 6.09 seconds. All three restored the same menu checkpoint and advanced 360 guest vblanks. The result fell within the variation of the controls, so the change was dropped.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
