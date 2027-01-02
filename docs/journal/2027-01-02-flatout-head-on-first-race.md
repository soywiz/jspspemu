# Measure the FlatOut Head On start grid in Chrome

## Scene and scope

Booted the local European release (`ULES00968`) on `27b05751`, accepted the default profile, and drove the first Single Race. The local grid checkpoint starts at guest VBlank 2,932 just before the start. All comparison runs used fresh Chrome contexts on Apple WebGPU, separate GE and CPU workers, and dedicated Wasm with on-demand compilation. They replayed the same 480 guest VBlanks with steering and acceleration. Warm results omit the first 120 VBlanks.

| Render setting | Warm game FPS | Warm guest VBlanks/s | Largest cold VBlank interval |
| --- | ---: | ---: | ---: |
| 4×, xBRZ, first launch | 23.16 | 46.33 | 1,485.94 ms |
| 4×, xBRZ, repeat | 23.42 | 46.85 | 164.89 ms |
| 4×, native textures | 23.41 | 46.81 | 166.86 ms |
| 2×, xBRZ | 28.35 | 56.69 | 162.56 ms |
| 1×, xBRZ | 27.79 | 55.59 | 221.44 ms |

Each replay presented 239 images, compiled zero JavaScript dynarec regions and reported zero Wasm failures. The gameplay cadence was one image every two guest VBlanks. The slow 4× clock persisted with native textures and after the long first-use interval stopped reproducing.

## Framebuffer access

A separate 4× trace recorded 179 CPU `accessVram` requests in 360 VBlanks. The waits took 6.14–6.20 seconds of approximately 8 seconds of replay time. The game repeatedly reads a single word at `0x04110000`. The GE trace recorded roughly one 256 × 16 and one 256 × 256 synchronous canvas read per presented frame. Both were full snapshot downloads from the deferred color write callback. A rare initial one-pixel probe also used the canvas.

The address is shared by a full 256 × 256 RGB565 color target with a 512-byte pitch and an eight-row RGBA8888 target with a 1,024-byte pitch. The diagnostic saw the latter target and a partially overwritten RGB565 snapshot together. It also saw a pending RGB565 snapshot alone. The RGB565 write had no asynchronous read preparation for the aligned word. The eight-row RGBA8888 band is shorter than the current regular RGBA mapping threshold. An initial owner probe collided with an existing local variable name. The corrected probe observed both target formats and the overlap. No production renderer behavior changed in this investigation.

Two scratch builds requested an asynchronous map for the aligned word. The first covered the RGB565 target. The second also covered the short RGBA8888 band. Both measured 23.83 presented FPS and 47.66 guest VBlanks per second after startup. They still made 179 VRAM requests in 360 VBlanks, with 6.06 and 5.96 seconds in the command respectively. An on-demand map alone leaves the sustained slowdown in place.

A deeper stack capture distinguished the two downloads. The 16-row canvas read happens in `ResidentFramebufferTexture` when `captureGap` fills a gap in its snapshot coverage. The 256-row read happens in `GeListProcessor.command` while resolving the guest word access. The first path needs to preserve the raw bytes of overlapping framebuffer owners across the two native pixel widths. The second path needs a packed CPU read without downloading the entire RGB565 texture through a canvas.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
