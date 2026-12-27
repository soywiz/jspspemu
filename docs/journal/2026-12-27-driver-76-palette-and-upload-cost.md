# Measure repeated palettes and WebGPU uploads in Driver 76

## Investigation

The opening-street replay still ran at roughly 54 FPS at 4× after the shared RAM fetch change. In a 3.6-second GPU-worker sample, the GE interpreter accounted for 259 ms of self time, palette loading for 165 ms, and queue buffer uploads for 149 ms. The worker spent about 1.4 seconds idle. The sample does not include execution inside the GPU.

An upload trace compared consecutive writes to the same buffer in 16 KiB regions. In 242 presentations, 80.3 MB of 228.2 MB in geometry uploads matched the preceding contents. Skipping those regions would split 483 writes into 842 dirty runs. Scanning and maintaining a mirror took 28.4 ms, alongside 74.0 ms in the original uploads. Only 4 KiB of the 367.1 MB of draw uniforms matched. This reuse strategy would add traffic to already fragmented geometry writes and misses almost all of the larger uniform stream.

## Verification

Replayed slot 4 in alternating six-second windows at 1920 × 1088 with xBRZ. A palette comparison without an intermediate subview reported 54.0 and 52.7 FPS. Reusing the cached palette's aligned comparison view gave 54.1 and 53.1 FPS. Three warmed controls gave 54.1, 54.4 and 54.0 FPS. The probes kept the existing palette snapshot and tail semantics. The new comparison and the upload mirror were removed. Driver 76 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
