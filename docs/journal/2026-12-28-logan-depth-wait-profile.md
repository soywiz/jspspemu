# Measure depth readback latency in the Logan’s Shadow ship fight

## Reproduction

Restored European slot 5 at guest vblank 25451 in Chrome with the dedicated Wasm backend and xBRZ textures. Fired for the first 93 vblanks and held a small rightward analog input from vblank 20 through 64. Each sample advanced 110 vblanks and presented 108 frames. It generated zero JavaScript CPU regions and showed no emulator error dialog.

The base profile took 3.404 s at 4× and 1.929 s at 2× after warming the same worker. A separate trace measured the guest’s depth reads. The 4× run awaited 109 maps from 115 halfword reads and spent 1.545 s in those waits. The 2× run awaited 23 maps from 117 reads and spent 47 ms in them. At both scales, most reads used the prefetched physical plane. The 4× delay accumulates across the frame’s read requests even with readback prefetch enabled.

PPSSPP enables software depth rasterization for UCES00710 and can wait for the worker’s guest depth writes by address. The Jpcsp software renderer reads and writes depth in guest memory through its renderer writer. The current WebGPU renderer samples the scaled attachment at native pixel positions after the draw, then publishes those samples through the GE worker. [PPSSPP depth option](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/assets/compat.ini#L1858) · [Jpcsp software depth writer](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/RE/software/RendererWriter.java#L59-L73)

## Trials

- Keeping depth in linear order for the GPU-to-CPU copy, then translating it on the CPU, took 3.488 s warm. The two physical-map controls took 3.437–3.452 s. Map waiting remained about 1.60 s in both paths.
- Disabling depth prefetch took 3.641 s warm. Read requests increased from 116–117 to 4,573, and the GE spent about 1.74 s serving them. The existing physical-depth prefetch stays in use.
- Specialized the common lit mesh states for power-of-two repeated bilinear filtering and separately for two fixed alpha tests with double modulation. The matched workload took 2.831–3.101 s warm in the controls, 2.821–2.867 s with the filter specialization, 2.790–2.828 s with the fixed tests, and 2.976–3.136 s with both. The controls also produced different final captures while keeping the same presentation count. These runs did not establish a repeatable gain or full visual equivalence. Both shader trials stayed outside the release.

The game stays in `5. slow`. Reducing the work after the GPU has produced the depth plane did not remove the wait at 4×.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
