# Isolate the 4× rendering slowdown in the Chains of Olympus menu

## Browser comparison

Exported one menu savestate from an isolated WebKit profile and restored the same bytes in both browsers. Each run advanced 300 guest vblanks with the Wasm compiler worker and native-size textures, using revision `e1f12b54` as the base. Headless Chrome 159 presented 59.1–60.0 FPS at 4×. Headless WebKit 27.2 presented about 41–44 FPS at 4× in the controls. Both reported zero generated JavaScript regions and zero Wasm failures. Repeating the WebKit checkpoint with the same production draw path gave 57.6–59.1 FPS at 1× and 58.7 FPS at 2×.

## Synchronization trials

Used an ordered shared-memory queue for small requests while retaining the port for large state transfers. Tested asynchronous notifications, timer polling, shared replies, asynchronous CPU enqueue acknowledgement and immediate guest dispatch after a reply. Bounded fence groups spanning flips reduced the median GE list lifetime from about 22–23 ms to about 5–6 ms. The combined queue and fence trial in one run moved 3.29 seconds into synchronous enqueue acknowledgements over five seconds. Asynchronous acknowledgements removed that counter and gave 44.8–47.0 FPS with port transport. Shared list completion handled 224–229 waits per sample and gave 44.5–45.3 FPS. The main-thread player reached 42.1–45.3 FPS at 4× with the same checkpoint.

In one 4× time trace, the next main guest thread step started a median of 0.04 ms after a list-sync reply reached the CPU worker. Same-worker dispatch and changing the transport did not recover Chrome throughput. A diagnostic that bypassed the final canvas copy still completed about 40–42 flips per second at 4×. The shared protocol, fence and presentation changes remained scratch trials.

## GPU timestamps

Sampled the same 60 command encoders per run after startup using WebGPU timestamp queries on the Apple adapter. In each sample, 59 GE render passes occupied 26.93 ms at 1×, 30.09 ms at 2× and 75.25 ms at 4×. One recurring render pass took 2.64–5.07 ms at 1×, 4.67–6.02 ms at 2× and 15.04–16.36 ms at 4×. The sampled framebuffer packing passes took about 4 ms total at 4×.

A tagged pass trace attributed the difference to the main 3D scene, on the two alternating display buffers at `0x04000000` and `0x0408c000`. The largest group comprised about 318 lit, fogged and textured mesh draws per pass with depth writes and a less-or-equal depth test. The recurring pass took 14.54–16.72 ms in tagged WebKit and 9.95–10.51 ms in tagged Chrome. One list in the tagged Chrome run took 1.15 s from enqueue to completion. The sustained throughput comparison uses the untagged Chrome runs.

An asynchronous fixed-effect mesh shader compiled variants for that draw state and used them on roughly 60,000–69,000 draws per replay. The first fixed-effect pipeline took 655 ms to prepare. The first linear-filter variant took 509 ms. The two fixed-effect replays delivered 41.8 and 42.8 FPS. The linear-only replay delivered 43.0 FPS. The surrounding controls ran at 41.0 and 42.6 FPS. The heavy pass still took about 14–17 ms after compilation. The shader trial remained outside the production renderer.

Quartering the scissor area for that draw group was a diagnostic with deliberately incomplete coverage. It yielded 41.6–42.8 FPS against 40.6–41.8 FPS in the surrounding controls. The number of draw commands stayed the same and the hot pass still took 14–18 ms. The test did not attribute the full cost to fragment shading in that draw group. Timing smaller parts of the render pass is the remaining diagnostic gap.

These timestamps measure GPU execution between pass markers. The installed Safari build has not been measured in this round.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
