# Measure mapped color readbacks after narrowing GE depth hazards

Repeated 360 guest VBlanks from the European Vineta K grid checkpoint in headless WebKit with Wasm, split CPU and GE workers, turbo, 4× rendering and xBRZ. The two control launches produced 43.61–43.71 FPS cold and 50.61–50.82 FPS warm. Every launch presented 358 frames with no JavaScript dynarec compilations or Wasm errors.

| Readback trial | Cold FPS | Warm FPS | Longest cold interval |
| --- | ---: | ---: | ---: |
| Map a single word when read | 45.93 | 51.62 | 151.06 ms |
| Map pitched RGBA rows when read | 45.37 | 51.24 | 125.20 ms |
| Stage RGBA rows for recently read targets | 43.21 | 50.37 | 129.04 ms |

A paired 200-VBlank trace repeated the control and mapped-row paths. The warm guests reached 47.04 and 47.14 FPS, respectively. Their measured CPU command timings for 16-bit reads at `0x04130380` totaled 1.68 and 1.74 seconds. Large canvas reads of the 256-wide RGBA region still occurred on 111 and 109 calls overall, respectively. The traces overlap CPU waits with GPU work and cannot attribute the time solely to the copy or the GPU. The mapped candidates remain out of the renderer. The runs establish timing and playback progression, with byte-for-byte verification still required for any future change to that path.

A separate bundled trial reused the calculated color target within each GE batch. The candidate reached 46.54 FPS cold and 50.05 warm, against 45.27/49.45 and 35.83/45.39 for the two controls. The spread between the controls exceeded the difference between the candidate and the faster control. No renderer change was made.

## Replay after the joined-strip fix

On `82547149`, repeated 360-VBlank normal-speed runs reached 51.27 FPS in WebKit and 55.85 FPS in Chromium at 4× with xBRZ, with 356 and 357 presentations. The repeated turbo runs reached 49.62 and 55.72 FPS with 358 presentations each. Native rendering without xBRZ reached 54.40 in WebKit and 59.54 in Chromium at normal speed. The first 4× normal run in each browser had a long second or third interval, peaking at 871.40 and 840.45 ms. Those stalls did not reproduce in the first traced runs or the turbo pair. No run compiled JavaScript regions or reported Wasm errors.

In the shorter cold trace, WebKit and Chromium paused for 127.00 and 162.83 ms at the second VBlank. Wasm emission, engine compilation, WebGPU work and the CPU's ordered GE requests overlapped in both. Chromium also took up to 47 ms on two asynchronous pipeline creations in the same interval. The trace did not record a corresponding long host-clock sleep.

The sampled 4× render-pass timestamps for the 200-VBlank turbo repeat totaled 308.3 ms of GE geometry work in WebKit and 219.7 ms in Chromium. The two display framebuffers accounted for 227.1 ms in WebKit and 148.5 ms in Chromium. The sampling added overhead and does not give total GPU utilization. The dominant display draws used fogged, textured strips with depth and clipping. The most frequent effect combination also occurred with per-strip mip bias. This led to the [fogged strip shader trial](2026-12-31-webkit-fogged-strip-shader.md).

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
