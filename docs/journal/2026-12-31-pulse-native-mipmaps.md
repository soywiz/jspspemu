# Measure native mip levels in WipEout Pulse

## Experiment

Regular PSP mip chains fit native WebGPU texture subresources. The trial uploaded each level to its own subresource and kept the existing four-bit bilinear and mip blending arithmetic. Sparse chains and levels with irregular dimensions still used atlas rectangles. An 8×4 test texture with 4×2 and 2×1 levels needs 168 bytes of logical RGBA texels in native storage. Its atlas needs 224 bytes. Driver-specific allocation overhead was outside this calculation.

A second trial used a single hardware trilinear sample when the stored mip chain fit, wrapping was repeat, and the draw had no alpha or color tests, destination feedback or projection. It kept the software LOD calculation. Hardware interpolation rounds differently from the PSP's successive truncations.

## Results

Tested 360 VBlanks from Moa Therma White at 2× with turbo, split workers and Wasm on desktop WebKit. Used the mobile viewport and the same inputs in both orders. The FPS figures count presented frames in the repeated run. Gaps are the largest intervals in the cold runs.

| Texture path | Warm FPS, first order | Warm FPS, reverse order | Cold max gaps |
|---|---:|---:|---:|
| Atlas control | 80.94 | 77.19 | 148 ms, 171 ms |
| Native levels, exact sampling | 80.44 | 79.50 | 792 ms, 179 ms |
| Native levels, hardware trilinear | 78.17 | 67.37 | 856 ms, 147 ms |

Native storage had warm throughput in the control's range. The trilinear prototype showed no gain. The long cold intervals did not repeat in the reverse order, so these runs cannot attribute them to the upload layout or sampler. Both variants stayed experimental.

The exact trial passed the build, 1,800 unit checks, 14 local server tests and a 4× mipmapped mesh comparison on Deno WebGPU. The checks exercised native mip uploads, the fallback atlas and palette-cache reuse. The server test needed permission to bind a local test port.

## Physical device setup

Safari Web Inspector attached over USB to the temporary HTTPS preview in iOS 26.6. The page reported a secure, cross-origin isolated context and exposed WebGPU. The preview contained browser build assets. The game must be opened from the phone's local files before measuring the race.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
