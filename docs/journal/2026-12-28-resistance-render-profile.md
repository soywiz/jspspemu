# Profile texture scaling and GE waits in the Rotterdam firefight

## Investigation

The [UMD state fix](2026-12-28-umd-states-without-legacy-queue.md) allowed the existing Resistance: Retribution slot 4 checkpoint to load at vblank 37,205. Replayed 180 guest vblanks with the same trigger sequence in each pass. Chrome used 4× rendering with WebGPU and the dedicated Wasm backend. Each pass presented 177 frames and generated zero JavaScript regions.

After one warmup, alternating xBRZ with unscaled textures took 4.737–4.767 s with xBRZ and 4.527–4.553 s with unscaled textures. The longest vblank intervals were 56–58 ms and 46–53 ms, respectively. Texture scaling accounts for part of the frame time in this scene.

A separate pair of 500 µs Chrome worker profiles sampled 869 ms in the CPU worker's GE mailbox wait with xBRZ and 761 ms with unscaled textures. The GE worker spent close to 2.9 s idle in both profile captures. Its active samples included triangle clipping, buffer expansion, texture lookup and command encoding. On the CPU worker, the JavaScript VFPU cross-product and quaternion helpers each accounted for roughly 60–74 ms in both modes. Profile sample totals are approximate and the wait does not identify which GE operation took the time.

No player settings or game category changed. The unscaled comparison still ran below full speed at 4×.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
