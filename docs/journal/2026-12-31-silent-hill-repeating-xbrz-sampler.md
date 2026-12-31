# Specialize 4× xBRZ sampling for repeating GE textures

## Investigation

After the WebKit mesh specializations, Silent Hill Shattered Memories (ULES01352) reached about 53 FPS warm at 4× in the street. The most frequent lit and fogged magnified mesh draws shared one texture configuration. Over the sampled portion of a warm replay, 26,135 culled strip draws and 9,319 depth-clamped triangle draws used 4× xBRZ, bilinear filtering on both branches, repeat in both directions and only the base mip level. The source rectangles in these groups had power-of-two dimensions.

A tiled xBRZ compute shader loaded the gradient neighborhood into workgroup memory. It initially stopped the replay because the WGSL shader needed an explicit conversion from unsigned to signed coordinates. The corrected build reached 52.84 FPS warm, against 52.97 FPS in the control. Combining tiling with a flat-color fast path reached 53.15 FPS warm with a 369 ms first peak. A separate set of changes modified the general GE sampler. Removing the mip branch for magnification reached 53.28 FPS warm. Sharing the bicubic tap coordinates reached 54.08 FPS, and combining the changes reached 54.29 FPS. The first launch of each of those builds recorded a peak in the 1.20–1.23 s range. The unchanged sampler's nearby control peaked at 134 ms.

Routing strips of at least 256 submitted vertices through CPU clipping reached 53.78 FPS warm against 53.26 FPS. The 128- and 32-vertex thresholds did not consistently improve throughput. Warm captures differed from the control by 18–22 pixels, so the existing strip path remains in use.

## Change

Select a separately compiled fragment shader for the existing WebKit magnified mesh families when the draw uses 4× xBRZ and a repeating power-of-two base texture with linear minification and magnification. The shader selects the scaled view or native band from the same footprint and uses bit masks for both repeating texture axes. It preserves the four-bit weights and truncation after each bilinear axis. Move through the existing presentation warmup and asynchronous pipeline admission. A distinct pipeline cache separates the texture configurations. The vertex shader remains shared with the existing specialized mesh path.

## Verification

The extended pipeline test exercises the additional shader, its readiness and its selection rules for filter mode, wrapping, dimensions, mipmaps and reconstruction factor. The old implementation failed the new pipeline assertion. The emitted general WGSL matched the previous revision byte for byte for all eight combinations of primitive-index support, dynamic effects and occlusion testing. The web build, 1,780 unit tests and 14 local server tests passed. Five PSP fixtures for exact texture sampling, modulation, texture sizes, mipmapping and render-target depalettization passed with Wasm and again with the interpreter.

An isolated GPU comparison ran the two actual WGSL sampling functions on four texture shapes and six UV mappings. It included negative repeating coordinates, magnification, minification and samples near the footprint boundary, with independent native and xBRZ texture bands. All 42,408 tested output pixels matched on both headless WebKit and Chromium.

## Browser replays

Each replay used the same saved street section for 300 vblanks at 4× with xBRZ. The control changed only the GPU worker bundle. Every replay presented 297 images and recorded zero JavaScript dynarec compilations and zero Wasm compilation failures.

| Browser and run | First FPS | Repeat FPS | First peak | Repeat peaks |
| --- | ---: | ---: | ---: | ---: |
| WebKit control | 51.31 | 53.20–53.30 | 135 ms | 27–37 ms |
| WebKit change | 51.98 | 53.79–54.08 | 133 ms | 27–30 ms |
| WebKit change, turbo | 51.87 | 54.02 | 131 ms | 25 ms |
| Chromium change | 57.97 | 59.48 | 138 ms | 34 ms |

The two warm WebKit capture pairs matched pixel for pixel. The first captures differed, and the same difference had previously occurred among scratch trials. The cold capture remains inconclusive. The two largest compilation waits for the specialized fragment module in the first traced trial were about 328 and 244 ms. They spanned multiple presentations while the general shader continued drawing. That trace recorded a 132 ms largest frame interval at the second vblank and no interval above 40 ms after vblank three. Later captures ran with an uncontrolled OS shader cache. The game remains in `5. slow`. Installed Safari and later gameplay remain unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
