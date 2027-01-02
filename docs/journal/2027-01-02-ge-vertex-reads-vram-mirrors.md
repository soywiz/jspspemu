# Read GE vertex data across VRAM mirrors

## Problem and change

A GE vertex read translated its starting address and took one contiguous view of physical VRAM. A logical read that crossed a translated mirror's 32-byte run fetched the following bytes from the wrong location. A three-vertex display list reproduced the error. The previous renderer read the first two position components and then zeros, and the same issue hid a through-mode sprite in Chrome.

Use the existing logical VRAM range reader for GE byte fetches. Contiguous reads still return a view. Reads crossing mirror runs collect each mapped range and retain the GE view's handling of pending framebuffer writes. This applies to callers of `readGeBytes`, including the ordinary vertex and index paths. It preserves the FastMemory RAM data-cache handling.

The hardware measurements and PPSSPP's software block transfer describe the translated 32-byte runs. The pinned Jpcsp memory normalization maps the four aliases into the same 2 MiB range without applying that permutation. [PSP hardware measurements](https://www.ppsspp.org/docs/psp-hardware/gpu/image-formats/) · [PPSSPP software transfer](https://github.com/hrydgard/ppsspp/blob/master/GPU/Software/SoftGpu.cpp#L3662-L3715) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Memory.java#L441-L450)

## Verification

- The display-list regression failed before the change with `20,20,0,0,0,0,0,0,0` and recovered the full vertex data afterward. The memory regression checks that both translated runs are resolved, including a pending GE write in the second run. The build, 1,852 unit cases and 15 server checks passed. The two loopback server tests initially failed in the restricted environment and passed when rerun with loopback access.
- The `gpu/ge/edram`, `gpu/ge/edramswizzle`, `gpu/primitives/rectangles`, `gpu/primitives/indices32`, and `gpu/primitives/continue` hardware fixtures passed with both Wasm and the interpreter.
- Chrome 159 WebGPU drew the synthetic sprite at native scale. The inside sample changed from RGB `(0,0,0)` to `(255,0,0)`, and the outside sample stayed black.
- Four cold Chrome processes replayed the same 420-VBlank Midnight Club L.A. Remix race at 4× with native textures and fast-forward. The parent GE worker achieved 44.22–44.33 presented FPS. The fixed worker achieved 44.38–44.53 FPS. All runs presented 418 images with byte-identical final captures and zero JavaScript dynarec compilations or Wasm failures. The fast-forward measurements cover this race segment under diagnostic settings.

## Render timing investigation

A separate sampled Chrome trace on `b938f1ea` measured 9.08 seconds of post-startup race activity. The samples placed about 2.31 seconds inclusively in GE draw preparation and about 469 ms in CPU mailbox waits for VRAM reads. Two exact-copy prototypes stayed outside production. Reusing the immutable palette identity measured 44.32–44.42 FPS against 44.54–45.24 in its controls. Copying small aligned vertex ranges as words measured 44.11–44.13 FPS against 43.95–44.21 in its controls. Each trial used the same 420-VBlank, 4× native-texture replay with fast-forward, and all final captures matched. Neither prototype established an improvement in the race.

## Screenshots

![Before, the synthetic sprite is absent from the framebuffer](./images/2027-01-02-ge-vertex-reads-vram-mirrors/before.png)

![After, the synthetic red sprite appears over the black framebuffer](./images/2027-01-02-ge-vertex-reads-vram-mirrors/after.png)

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
