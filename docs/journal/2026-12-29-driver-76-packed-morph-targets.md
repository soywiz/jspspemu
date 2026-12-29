# Upload selected morph vertices in their packed layout

## Problem

Driver 76 frequently draws textured triangles with two morph records per vertex, byte texture coordinates, normals and positions, and RGB565 colors. One record has weight 1 and the other has weight 0. The renderer previously expanded the selected record into a 36-byte float and RGBA layout before uploading it.

## Change

For eligible textured triangles, the WebGPU renderer uploads the original interleaved records. The vertex stride spans both records and the attribute offsets point at the selected one. The existing byte and RGB565 readers decode that record in the clipping and texture setup code and in the vertex shader. Weight interpolation and formats that need it still use the CPU morph decoder. PPSSPP and Jpcsp both apply the byte normalization and RGB565 expansion while accumulating weighted targets. [PPSSPP vertex decoder](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Common/VertexDecoderCommon.cpp#L436) · [Jpcsp vertex reader](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/graphics/VertexInfoReaderTemplate.java#L119)

## Measurements

Alternated the published and changed paths on Driver 76 (Europe), slot 4, using Wasm, xBRZ and 4× internal resolution in muted headless Chrome with the Apple WebGPU adapter. Each row covers a 480-vblank replay after a 60-vblank lead-in. Every run presented 479 frames and compiled zero JavaScript regions. The byte counts cover morph vertices prepared during the lead-in and measured window.

| Trial | First restore | Warm restore | Warm turbo | Slowest 120 vblanks in the warm pass | Warm morph vertex bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Decoded upload | 8.896–9.199 s | 8.859–9.198 s | 8.776–9.264 s | 2.469–2.601 s | 75.23–75.32 MB |
| Packed upload | 8.831–9.070 s | 8.830–9.103 s | 8.713–9.130 s | 2.431–2.520 s | 47.14 MB |

The final replay confirmed a 37% reduction in prepared morph vertex bytes. The timing ranges overlap, although paired passes were shorter. Driver 76 remains in the slow category. Copying just the selected record into a contiguous buffer used about 29 MB and gave no warm replay gain. Extending the clipping cache also gave timings within the raw variant's spread and increased the first-restore times in the exploratory comparison. That cache trial revealed that different offsets in the same interleaved data require separate cache entries. The published path keeps the earlier clipping policy for morph draws.

## Verification

The new WebGPU regression compares pixels from both selected targets and a mixed draw against the CPU-decoded reference at 4×. It also checks the upload size. The earlier renderer uploaded 108 bytes for the three test vertices, where the packed path uploads 60. The web build, 1,424 emulator unit tests, 14 serving checks, and 80 standalone WebGPU edge tests passed. Six Wasm integration cases passed for PSP morphing, vertex colors and texture coordinates, texture precision, lighting and shade mapping.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
