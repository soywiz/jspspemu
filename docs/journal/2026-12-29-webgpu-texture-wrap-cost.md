# Reduce fragment texture addressing cost

## Problem

Driver 76 spends much more time in WebGPU render passes at 4× than at 1×. A texture fetch in a repeating region computed both the positive and negative integer modulo expressions, and bilinear filtering repeats the address calculation for every tap.

## Change

Use the low coordinate bits for power-of-two repeat regions, including negative coordinates. For other widths and heights, compute one signed remainder and add the period when the remainder is negative. The framebuffer can supply non-power-of-two regions. Clamp and the GE's four-bit bilinear interpolation follow the existing paths.

PPSSPP's software sampler masks coordinates in its repeat path. Jpcsp decodes repeat and clamp independently for S and T from the PSP's texture wrap command. [PPSSPP software sampler](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/GPU/Software/Sampler.cpp#L415) · [Jpcsp texture wrap command](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5160)

## Measurements

Replayed Driver 76 slot 4 in muted Chrome headless on Apple WebGPU at 4× with xBRZ and the Wasm CPU backend. The first comparison recorded 479 presentations in each 480-vblank timing window. The GPU counters included an additional 60-vblank lead-in.

| Warm replay | GPU render-pass time | Wall time, 480 vblanks | Slowest 120 vblanks |
| --- | ---: | ---: | ---: |
| Original, first control | 7,430.9 ms | 8,034.7 ms | 2,249.1 ms |
| Repeat address change | 6,688.2 ms | 7,778.7 ms | 2,109.7 ms |
| Repeat address change with shared bilinear coordinates | 6,576.9 ms | 7,802.2 ms | 2,069.1 ms |
| Original, second control | 8,366.7 ms | 8,976.3 ms | 2,649.4 ms |

Computing the adjacent bilinear coordinates from the wrapped base texel saved another 111 ms of GPU pass time in this trial. Overall wall time was similar. The committed change uses the repeat address calculation alone.

An ordered repeat ran the change, two original controls, and the change again. Each trial measured 600 vblanks after the lead-in and produced 599 presentations. Both warm and turbo trials lowered GPU pass time. At normal speed the wall-time ranges overlap. The last first restore was slower than both controls, and one timed render-pass total overlapped the controls. The 4× slow section still exceeds two seconds per 120 vblanks.

| 600-vblank replays | Original GPU pass time | Revised GPU pass time | Original wall time | Revised wall time |
| --- | ---: | ---: | ---: | ---: |
| First restore | 9.25–9.26 s | 8.26–9.34 s | 10.66–10.75 s | 10.22–11.26 s |
| Warm | 9.22–9.37 s | 8.29–8.82 s | 10.47 s | 10.01–10.70 s |
| Turbo | 9.40–9.72 s | 8.31–8.49 s | 10.45–10.80 s | 9.75–10.19 s |

Chrome reported zero JavaScript CPU regions, Wasm failures or GPU timestamp errors across the replays.

## Verification

The new WebGPU render test uses a negative U across a repeat seam and a negative V clamped to the first row. It checks the nearest sample and the exact bilinear byte result. A separate address calculation check matched the previous formula over 680,034 size, mode and coordinate combinations, including non-power-of-two dimensions.

The build, 1,369 unit tests, 12 local server tests, 76 WebGPU scaled-edge tests, and 13 PSP texture fixtures on Wasm passed. The sandboxed Deno run could not see the local GPU, and its Metal-enabled rerun passed the same suite.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
