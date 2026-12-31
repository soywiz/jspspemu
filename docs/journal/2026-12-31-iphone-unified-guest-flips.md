# Trace guest framebuffer flips with a unified iPhone worker

## Problem

The unified worker advanced 120 guest VBlanks in about two seconds in earlier iPhone traces, while producing far fewer visible frames than the split worker. The [split-worker dispatch measurements](2026-12-31-iphone-ge-stall-dispatch.md) established a separate bottleneck in that topology.

## Physical-device measurements

The iPhone 16e ran the same WipEout Pulse UCES00465 checkpoint and input sequence from guest VBlank 5461 to 5581. The probes counted guest framebuffer address changes and WebGPU presentations independently. The 2D fallback was counted separately. Rendering used the unified Wasm/WebGPU worker with FSR and FXAA off. Shader profiling captured host operations without GPU timestamp queries.

| Scale and pace | Guest flips | WebGPU presentations | Elapsed | Presented FPS |
| --- | ---: | ---: | ---: | ---: |
| 1× normal | 55 | 55 | 2.290 s | 24.0 |
| 2× normal | 57 | 57 | 2.004 s | 28.4 |
| 4× normal | 39 | 38 | 2.081 s | 18.3 |
| 4× turbo | 119 | 118 | 8.166 s | 14.4 |

Normal 4× baseline repeats also presented 32 and 27 frames at 13.1 and 12.0 FPS. The respective guest flip counts were 32 and 29. The software renderer contributed zero and two frames. Most calls to the WebGPU scanout reused the same image. The probe found no scanout failures from dirty CPU writes or a mismatched framebuffer format. A small number of startup calls had no matching render target.

In the 4× turbo pass, 117 draw-sync calls returned guest waits and zero returned waits identified as host-only by the existing predicate. The 119 guest flips show the higher image count when guest time waits for pending host rendering in turbo. The elapsed time shows the cost of processing every frame.

A separate instrumented turbo replay took 8.768 s and presented 118 WebGPU frames. Guest thread steps occupied approximately 2.002 s, and the renderer draw callback spans accumulated 1.867 s. Geometry encoding and submission accounted for 857 ms inside renderer work, with 207 ms waiting for an earlier submission fence. Sampled task dispatch waits added up to 242 ms. The spans overlap and leave additional time unassigned. The first run of this instrumented build had a 276 ms guest VBlank gap.

## Experimental paths

- Resuming the GE inline after each draw, with an 8 ms bound, produced 11.3 and 14.7 presented FPS. The guest flipped more often than in the unmodified normal-speed control, while wall-clock throughput stayed below the split-worker control.
- Treating intermediate GPU work as a host wait and returning to a guest wait when the list needed guest progress produced 114 and 116 guest flips at 12.1 and 13.8 presented FPS. The repeated test switched one wait back to guest dispatch.
- Dispatching up to eight short tasks through the native microtask queue per 4 ms window produced 9.6 and 13.8 presented FPS. The bound preserved periodic host tasks, and it did not recover sustained throughput.

These isolated samples kept the renderer topology setting unchanged. They establish that the normal unified path produces fewer guest flips on this phone. They do not establish that the low visible rate stems from the browser discarding completed frames.

## Verification

- All reported replays reached VBlank 5581 with zero JavaScript dynarec compilations and zero Wasm compilation errors.
- An early profiler export carried the previous worker URL, so its counts lacked the flip probe. The repeated run supplied both frame counts and guest flips.
- The scoped Safari preview returned to the interactive split-worker race after measurement.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
