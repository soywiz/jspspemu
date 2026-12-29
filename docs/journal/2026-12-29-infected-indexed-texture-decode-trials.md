# Measure indexed texture decoding when resuming Infected

## Investigation

Two traces at 4× spent about 13 ms in texture binding during the first resumed frame. Of 475 bindings, 160 uploaded a texture. Indexed decoding took about 5.7 ms. The largest swizzled CLUT8 level, 512 × 256, took about 2 ms to decode by unswizzling the image and applying the palette.

Compared the current decoder with a lookup table for CLUT8, fused byte reads for CLUT4 and CLUT8, and fused 32-bit reads for CLUT8. Each replay restored the same slot 5 checkpoint and advanced 120 guest vblanks in an isolated headless Chromium profile. The comparison used eager native Wasm code generation to reduce variation from first-use CPU compilation. Every sample presented 119 images and generated zero JS dynarec regions.

| Decoder | First interval between resumed vblanks | Texture binding | Level decoding |
| --- | ---: | ---: | ---: |
| Current, two runs | 67.99–68.12 ms | 13.07 ms | 5.63–5.73 ms |
| CLUT8 lookup table, matched run | 66.50 ms | 12.80 ms | 5.92 ms |
| Fused byte reads, two runs | 70.03–81.36 ms | 14.95–17.07 ms | 7.44–8.90 ms |
| Fused 32-bit reads, two runs | 73.03–74.53 ms | 14.00–14.75 ms | 6.49–6.50 ms |

The second lookup-table run took 74.60 ms between the first two resumed vblanks. It began with 3,216 linked Wasm regions, compared with about 13,625 in the other runs, and prepared 161 regions during the first frame instead of one. Its wall time is unsuitable for a paired comparison. The word-based decoder reduced the largest CLUT8 level from about 1.94 ms to 1.45 ms, with a higher aggregate cost across the textures. The byte-based decoder eliminated 159 unswizzle calls and also increased the aggregate cost.

## Verification

Compared the rendered scene at the end of each replay against the control, excluding the animated browser overlay. All six trial captures had zero pixel difference in the compared region. The lookup table needs a repeatable frame-time gain, and both fused paths increased the measured texture workload. The scratch decoders were discarded. The remaining resume hitch includes texture upload, draw preparation and native Wasm first-use costs.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
