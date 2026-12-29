# Measure packed bilinear filtering in Driver 76

## Investigation

Replayed slot 4 of Driver 76 (Europe) at 4× with xBRZ textures and Wasm on the Apple WebGPU adapter in muted headless Chrome. Both packed samplers put two eight-bit channels in each 32-bit word and truncate the result after each axis. PPSSPP's software sampler uses that two-stage truncation, including in its packed implementation. Jpcsp handles the PSP's independent minification, magnification and address modes in its GE command dispatcher. [PPSSPP sampler](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/Software/Sampler.cpp#L829) · [Jpcsp filtering commands](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L5138)

| Warm comparison over 480 vblanks | Control wall | Trial wall | Control GPU passes | Trial GPU passes |
| --- | ---: | ---: | ---: | ---: |
| Packed integer unpacking | 8.423–8.509 s | 8.223–8.412 s | 6.323–6.335 s | 6.049–6.172 s |
| Packed unpacking with shifts and masks | 7.880–8.255 s | 8.290–8.347 s | 6.268–6.302 s | 6.153–6.227 s |

All runs presented 479 frames and compiled zero JavaScript regions. GPU pass totals include the 60-vblank lead-in and can overlap with CPU work. In a separate warm repeat, the first packed version took 8.046 s, inside the 7.910–8.275 s control spread. Its `unpack4xU8` builtin needs the packed integer WGSL language feature. The shift-and-mask version used core WGSL and did not improve total time consistently. Separate changes that skipped duplicate taps, used unsigned differences, or omitted the fragment depth output when the depth comparison always passes and depth writes are disabled also showed no replay gain. The renderer kept its existing filter. [WGSL language extensions](https://www.w3.org/TR/WGSL/#language-extension)

One changed shader showed a 1.097 s first-restore peak in a previously used profile. With the graphics caches moved out of fresh copies of the same seed profile, the longest of the first 60 vblank intervals was 176–177 ms for the shift-and-mask variant and 179–190 ms for the controls. Both variants presented 120 frames during the measured 120-vblank window. The warm laps still showed a slower section, so Driver 76 stays in the slow category.

## Verification

A WebGPU regression renders all 256 combinations of horizontal and vertical four-bit weights and compares the resulting RGB and alpha against independent integer blends. A control shader that postpones truncation until after the vertical blend fails at weights 1 and 1. The original filter and the packed trial pass. The original filter passed all 79 standalone WebGPU edge tests with the added case.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
