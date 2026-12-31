# Isolate WipEout Pulse's rendering cost on a physical iPhone

## Measurement

Used Safari on an iPhone 16e and the European Moa Therma White checkpoint at guest VBlank 5,461. Safari loaded the CHD by HTTP range requests over the development tunnel. The matched test held acceleration for exactly 120 guest VBlanks. It used split workers at 4× with presentation filters disabled. Each launch replayed the checkpoint twice. The transfer of the checkpoint from the Mac took several seconds and is outside the gameplay timings.

| CPU and presentation path | First replay, presented FPS | Repeated replay, presented FPS | Longest first VBlank interval |
| --- | ---: | ---: | ---: |
| Wasm, standard, first launch | 17.5 | 21.0 | 231 ms |
| JavaScript, standard | 16.2 | 20.9 | 628.2 ms |
| Wasm, standard, second launch | 17.6 | 17.1 | 234.8 ms |
| Wasm, render at 4× and downsample the canvas to 2× | 17.7 | 23.1 | 459.8 ms |
| Wasm, direct copy into an RGBA canvas at 4× | 17.7 | 21.0 | 250.2 ms |

All Wasm runs recorded zero JavaScript dynarec compilations and zero Wasm failures. A preliminary comparison measured fixed intervals of wall time, so the engines rendered different distances along the track. That trial produced a larger apparent separation. Matching the guest VBlank range established comparable warm throughput and a shorter worst cold stall for Wasm in this sample. The warm Wasm control still varied between launches.

## Geometry and canvas output

A separate five-second Wasm profile at 4× collected hardware GPU timestamps on the phone. Thirty-one sampled `GE geometry` passes accumulated 444.3 ms, with a maximum of 76.5 ms. Six `blit presentation` samples accumulated 41.0 ms. The host spent 2.4 ms across 29 canvas submission calls and recorded zero synchronous framebuffer reads or shader compilation calls in that window. These are sample totals from different passes, so they cannot be added into one frame or compared as percentages of the full workload.

A diagnostic run kept the GE and frame latching active and skipped the final GPU canvas submission. It delivered 26.8 and 30.8 guest VBlanks/s, compared with about 17.8–22.0 VBlanks/s in the standard Wasm runs. The canvas did not present fresh frames in that diagnostic. The result includes both the final GPU work and any effect that submitting to the browser canvas has on the queue and compositor. The 2× canvas prototype improved one warmed run and had a larger cold stall than either Wasm control. The same-format canvas copy was within the standard control's range. Both variants remained outside production.

On headless macOS WebKit, separately instrumented three snapshot loads. Each recreated one transfer shader module and ten compute pipeline handles. The measured synchronous creation took at most 0.06 ms per load. This rules out the API creation calls as the source of the measured cold interval on that setup. It does not time the GPU's first use of those pipelines.

## Verification

The previous snapshot fix passed its build and all six Linux integration shards after repeating shard 5. The first attempt failed the timing-sensitive `threads/scheduling/scheduling` case. That case passed on the same local Wasm bundle before the CI retry. The tests still compare scheduling order. [CI run](https://github.com/soywiz/jspspemu/actions/runs/53005967012)

The ngrok quota was exhausted before the direct-copy trial. A scoped temporary HTTPS tunnel resumed the trial. It served the game and checkpoint with verified partial responses and allowed Safari to reuse the checkpoint within the session. The last row uses the replacement tunnel. The gameplay clock starts after the checkpoint loads.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
