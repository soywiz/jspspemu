# Measure texture wrapping and strip submission in the ship fight

## Investigation

After enabling [the dithered-mesh specialization](2026-12-27-logan-dithered-mesh-pipeline.md), the first firefight in Logan’s Shadow still ran at roughly 31 FPS at 4×. The timestamps put most of the GPU time in the two 512-wide scene targets. The matrix and vertex paths handle a mixture of GPU-pulled strips and indexed triangles. The dominant textured draws use the PSP’s fixed-point bilinear filter.

- A shader prototype computed the two wrapped coordinates per axis once for all four bilinear taps. It used a bit mask for power-of-two dimensions and a signed remainder for the other dimensions. The two prototype replays measured 29.4 and 29.3 FPS. The controls measured 29.1 and 30.2 FPS. The arithmetic change did not improve the fight.
- A second prototype routed the GPU-pulled triangle strips through the existing CPU clipping and indexed draw path. This tested whether sharing vertex work on the host GPU outweighed the CPU clipping and additional submissions. The prototype averaged 28.6–28.8 FPS compared with 30.6 FPS in the warmed-up control.

Both experiments used the ship fight in slot 5 at 1920 × 1088 with xBRZ, the same firing sequence and roughly six seconds per replay. They remained local browser probes. The title stays in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
