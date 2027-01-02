# Reuse GE position projection and texture-plane vertices

## Change

The later part of the first HIN race still slowed during a dense section with almost 291,000 WebGPU draw preparations over 120 guest VBlanks in a diagnostic run. The same normal-speed race at 4× and 2× differed by 0.34 FPS over 360 VBlanks. The dense interval spent substantially more time preparing draws than the final interval, with very little scalar VRAM traffic.

The draw driver now reuses the GE position transform while its matrix stays valid. That transform retains the matrix operand exponents and shares the current vertex exponents across the rows, using the existing ordered float24 arithmetic. It is discarded whenever the driver rebuilds the matrix. Texture-plane construction reuses a temporary position and up to 48 per-batch samples. Returned interpolation coefficients remain independent of those objects.

## Verification

- The old driver fails the regression that checks vertex sample reuse. The tests also project the same vertex across changes in world, view and projection matrices, and compare the retained planes before and after the scratch samples are used again. The build, 1,835 unit checks, 15 local server and player checks, and PSP fixtures `gpu/exact/texture`, `gpu/texmtx/uvs`, `gpu/clipping/homogeneous` and `gpu/texcolors/rgb565` passed.
- At 4× with xBRZ, two independent 360-VBlank controls measured 54.80 presented FPS. Two fresh launches of the final change measured 55.32 and 55.36 FPS with longest intervals of 168.15 and 172.58 ms. Both reached at least 55.42 FPS in every 60-VBlank window after startup. Every run presented 359 images, with no JavaScript dynarec compilations or Wasm failures. One final capture matched the control exactly. The other differed by at most one channel value across 26 of 691,200 pixels.
- Reusing only the temporary positions and vertex samples reached 55.00–55.23 FPS in a separate pair. Retaining the transform on top reached 55.32–55.45 FPS in the next comparison. Two final runs that overlapped the unit suite measured 53.93 and 54.05 FPS. The gain is modest and the densest section remains sensitive to host load.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
