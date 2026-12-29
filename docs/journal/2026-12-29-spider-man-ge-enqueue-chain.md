# Locate the graphics work behind Spider-Man 3's enqueue waits

## Verification

Replayed Spider-Man 3 from slot 1 in Chromium at 4× with xBRZ. The timed combat window spans guest vblanks 8818–8944. A matching replay presents 126 frames and submits 378 GE lists. Code under test started at `d0f4af52`.

The Wasm profiles attributed 474–487 ms of CPU-worker samples to the synchronous enqueue wait. The GE worker spent about 1.55–1.63 s idle in the same 2.50 s instrumented windows, with active samples in list decoding, draw preparation and WebGPU calls. Matching uninstrumented warm runs ranged from 2.42 to 2.50 s in explicit Wasm and 2.43 to 2.50 s in the JavaScript backend, which can run shared Wasm blocks too. The two backends presented the same number of frames. Their representative final images differed in 1,437 pixels on the enemy model, so this is a throughput comparison and does not establish exact rendering parity. Explicit Wasm generated zero JavaScript regions.

The game submitted three complete lists from the same three addresses in sequence, with no stall, context arguments or CPU VRAM writes on those requests. Of 481 ms spent inside the three enqueue calls in a matching warm run, 429 ms came from the second request at `0x09b9dbc0`. The control trace attributed 426 ms to delivery of that request, 1 ms to processing it and 3 ms to waking the caller. About 411 ms of delivery time overlapped GE list processing, including 245 ms inside synchronous draw preparation. The intervals are nested.

## Ordered acceptance trials

- An experimental mailbox let the GE accept an enqueue in its command loop or between draw batches without yielding to unrelated port traffic. It preserved port order and retired the later message for the accepted request. Both placements kept the matching workload and canvas. The decoder placement accepted the second list after 1.4 ms instead of 426 ms in the warm trace, but the third list then spent 438 ms waiting for delivery. Matching warm runs still took around 2.4–2.5 s.
- Allowing both consecutive requests to be accepted early reduced time inside the calls. All submissions returned successful list IDs. The guest submitted only 18–27 lists and presented 6–9 frames in the first six turbo windows. Normal pacing presented 110 frames and submitted 330 lists. Those windows are incomplete and cannot be used to claim a speed increase.
- Holding turbo's idle clock during active WebGPU draws increased presentation to 41–54 frames. Holding it through the complete runnable GE queue, including the space between draws, restored 126 presentations, 378 enqueues and the reference canvas. The matching warm checkpoint took 2.414 s, with 41 ms inside enqueue calls. The stock warm range was 2.410–2.514 s, with 470–484 ms inside those calls. Keeping the same graphics workload moved most of the wait to guest idle time.

The mailbox prototypes were discarded. The game remains in `5. slow`. Reducing the time needed to finish the already submitted lists remains necessary for this checkpoint. The timing includes host execution and synchronization and is not a GPU timestamp.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
