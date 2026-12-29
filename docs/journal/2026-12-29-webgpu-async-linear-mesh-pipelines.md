# Compile linear mesh shader variants without waiting to draw

## Problem

The 4× Driver 76 replay still slowed after the repeat addressing change. In one 540-vblank trace, about 337,000 draws used the mesh shader with linear minification and magnification. About 193,000 used mipmaps, and the rest used the magnification path without mipmaps. Both used zero edge bias.

## Change

Draw using the cached general mesh pipeline while WebGPU compiles a specialized pipeline. Allow one optional pipeline compilation in flight. Once ready, the pipeline fixes the linear filtering and mipmap choices and skips derivative corrections for zero GE edge bias. The driver selects the variant only for the existing mesh shader, with both filters linear and both edge offsets zero. A rejected request leaves that pipeline on the existing shader. [WebGPU asynchronous pipeline creation](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/createRenderPipelineAsync)

## Measurements

Replayed Driver 76 at 4× with xBRZ and Wasm in muted headless Chrome on Apple WebGPU. The checkpoint lead-in covered 60 guest vblanks. GPU render-pass timestamps include both the lead-in and the following 480 vblanks. The wall time excludes the lead-in.

The first synchronous combined specialization cut warm GPU pass time from 7.01–7.29 s to 6.61 s, with a 747 ms first-restore interval. Specializing the two parts individually overlapped the control in warm replays. The separate reciprocal and scale arithmetic trials also overlapped the controls, despite matching over 16.5 million signed reciprocal inputs across the normal-output range in a numerical check.

The initial asynchronous trials used the specialized pipeline for about 335,000 draws in warm runs. Immediate asynchronous compilation gave 6.76 s of GPU pass time and 8.19 s of wall time. Waiting for 20,000 ordinary mesh draws before requesting a variant gave 6.94 s and 8.21 s. The two controls gave 7.57–7.65 s and 8.41–8.48 s. The longest first-restore interval was 121 ms with immediate compilation and 215 ms with the delayed variant, compared with 225–546 ms in those controls.

The final comparison used four new Chrome profiles with the same save and stored guest compilation data. Each run presented 479 frames in the 480-vblank timing window. The revised build completed five asynchronous pipelines in each first restore. First-restore peaks ranged from 242 to 247 ms with the change, and the two control peaks were 247 and 1,299 ms. There were zero JavaScript CPU regions, Wasm failures or pipeline errors.

| Warm repeat | GPU render-pass time | Wall time | Slowest 120 vblanks |
| --- | ---: | ---: | ---: |
| General mesh pipeline | 7.057–7.063 s | 8.123–8.236 s | 2.268–2.318 s |
| Asynchronous linear mesh variants | 6.490–6.516 s | 7.973–7.977 s | 2.188–2.189 s |

## Verification

The pipeline unit regression checks rendering during compilation, cache selection across both mip states and rejection handling. It failed before implementation because no asynchronous request was made. All 272 GPU unit cases and 77 WebGPU scaled-edge cases passed. At 4× on Metal, direct and projected texture coordinate tests with xBRZ and a mipmapped mesh test compare every sampled pixel before and after the pipeline switch with the full shader. Driver 76 remains in the slow category until it sustains full speed on the route.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
