# Measure draw parameter storage and projection shortcuts in Spider-Man 3

## Investigation

The second graphics enqueue in the combat snapshot waits while the GE processes the first list. Two experiments targeted that processing time. Each used Chromium, WebGPU at 4× with xBRZ, and the same slot 1 combat replay. A matching window contains 126 presentations and 378 successful enqueues from guest vblanks 8818–8944, with final canvas fingerprint `-95140683`.

- **Per-draw parameters in read-only storage.** A render pass bound one storage buffer. Each draw selected its parameter block using the upper bits of the instance index, and the CPU packed blocks on 16-byte boundaries. The experimental shader initially failed derivative-uniformity validation after replacing uniforms with per-primitive accesses. For the retry the diagnostic was disabled in the experimental shader, with one parameter index per logical draw. Ten of twelve windows matched. Matching warm runs took 2.437–2.494 s in the control and 2.430–2.529 s with storage. Time in enqueues was 475–488 ms and 466–482 ms respectively. One storage cold window made no presentations or enqueues, and one control warm window had a different final image. Those windows were excluded from the timing ranges.
- **Sparse perspective multiplication.** A trace found that 160,895 of 172,611 projection multiplies used the same five nonzero positions. The prototype prepared a multiplier for those positions and a finite affine right operand. It kept the original GE float24 rounding and used the general multiply for exceptional values. Ten of twelve windows matched. Matching warm runs took 2.450–2.510 s in the control and 2.451–2.486 s with the shortcut. Matching cold runs took 2.593–2.613 s in the control and 2.633–2.637 s with the shortcut. Two shortcut warm windows presented 118 or 120 frames and were excluded.

The overlapping warm ranges do not establish a throughput gain for either change. Both prototypes were discarded. Spider-Man 3 still runs at roughly 50–52 FPS in this combat window, and the remaining work is to find a graphics change that reduces the elapsed time while preserving the replay workload and output.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
