# Profile the 4× Attica fight in WebKit

## Replay

Restored the European release checkpoint at guest vblank 45,041 and replayed the same movement and attacks in the first playable fight. Both headless browsers used the Apple WebGPU adapter on the same host, the Wasm CPU backend, native-size textures and one render sample. FSR, FXAA and frame generation were disabled.

## Findings

With lightweight GE timing, WebKit presented all 485 framebuffer flips in the warmed 600-vblank run, at 48.4 FPS. Chromium presented all 597 flips in the equivalent run, at 59.6 FPS. The browsers kept pace with the guest vblanks. The gap was already present when the game swapped buffers.

Longer WebKit replays advanced 2,700 guest vblanks each. At 2×, the first pass averaged 58.2 FPS and the repeated pass averaged 59.0 FPS. At 1×, the averages were 58.5 and 59.2 FPS. The slowest full one-second windows after warming were approximately 50 FPS at 2× and 55 FPS at 1×.

In a separate GPU timestamp trace, the passes targeting the two alternating main color buffers totaled about 139 ms in WebKit and 65 ms in Chromium. The largest sampled pass took 4.29 ms and 2.35 ms respectively. The pack compute passes totaled about 3.8 ms in each trace. These totals cover a sampled set of command encoders early in the fight. CPU worker waits and GPU passes overlap.

The warmed WebKit trace recorded 6,736 primitive-triggered GE barriers over 498 frames and about 24 ms inside GPU queue fence promises. Most sampled barriers were associated with through-mode strips or sprites sampling framebuffer textures. Bounding the color writes of short through-mode batches by their actual vertices yielded 6,750 primitive barriers over 499 frames and 49.7 FPS, compared with 49.6 FPS in the control. This rules out overestimated write bounds as the main source of the sampled barriers.

## Trials

- Allowing early occlusion rejection for extra stencil states gave overlapping results across short replays. The candidate must preserve stencil updates on both depth outcomes.
- Using a coarse strip clip classifier with the exact fallback made the cold pass slower in one replay and gave comparable warm throughput. The trial retained the production clipping decisions.
- Binding the live depth attachment during read-only blend draws removed depth copies in those draws. It produced 49.9 FPS warm compared with 49.3 FPS in its control. The WebKit probe recorded no validation errors. Pixel equivalence and repeatability remain unverified.
- Bypassing the host buffer-swap wait produced 46.6 FPS on the first pass and 49.9 FPS on the repeated pass. PPSSPP's compatibility hook for this release waits one guest vblank after subsequent framebuffer swaps. It caps the accelerated game at 60 FPS. [PPSSPP compatibility configuration](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/assets/compat.ini#L914-L917), [frame pacing hook](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/HLE/ReplaceTables.cpp#L1999-L2009)
- Turbo completed 600 guest vblanks in 1.75 seconds on its repeated run. The game produced 67 flips in that interval. Turbo advanced guest time faster while the flip rate remained below the real-time result.
- Preparing the recorded GE render pipelines asynchronously in a fresh session before restoring the fight left only one synchronous base pipeline creation. The longest interval was 349 ms with prewarming and 359 ms in the control. This trial leaves the first hitch unexplained by base render pipeline creation alone.
- Relaxing the GE publisher's reads of its own page table while retaining atomic writes reduced the measured publication time from 13 ms to 6 ms over the warmed run. Building the table still took about 110 ms in both samples. The saving is under 0.02 ms per displayed frame.

## Cold CPU execution

The instrumented first vblank took 391 ms. Guest thread steps accounted for 338 ms, including 65,130 visits to the Wasm region preparation path. The sampled synchronous GE mailbox wait took 6.7 ms. On the second load, the first vblank took 34 ms with eight preparation visits. These counts include lookups for already queued regions.

In a second cold trace, the busiest entry accounted for 1,813 of 70,307 visits. This workload is spread over many entries.

Reducing compiler requests from 24 regions to four or one increased the longest cold interval from 364 ms in the control to 412 ms and 630 ms respectively. The smaller requests used a zero-delay timer when a batch was incomplete. A separate interpreter trial split dispatch by primary opcode. Its first version checked extra encoding bits for one-instruction opcode groups and stalled when replaying the checkpoint. Preserving the original group behavior gave zero mismatches across 500,000 seeded instruction words. The corrected replays had first intervals of 305 and 372 ms around a 329 ms control.

Reusing the compiled path's cycle checks while interpreting gave longest cold intervals of 339 and 356 ms around a 359 ms control. Warm throughput stayed within 0.4 FPS of the control. The small differences fit the run-to-run variation.

## Verification

The replays reported zero Wasm failures and generated zero JavaScript dynarec regions. Performance comparisons used the GE renderer and mailbox counters. All variants ran as local probes outside the shipping code. Sustained 60 FPS at 4× and the same replay in installed Safari remain open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
