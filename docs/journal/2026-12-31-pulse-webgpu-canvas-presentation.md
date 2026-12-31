# Measure the WebGPU canvas presentation cost in WipEout Pulse

## Presentation path

The player transfers control of the visible WebGPU canvas to an `OffscreenCanvas` once at launch. In split-worker mode, the GE worker owns that canvas. In unified-worker mode, the emulator worker owns it. Presentation copies the rendered PSP surface to the current WebGPU canvas texture or uses the configured presentation shaders. The visible framebuffer stays on the GPU during presentation. At 4× without presentation scaling, the canvas uses a 2048 × 1088 texture that includes the PSP framebuffer pitch. The visible crop is 1920 × 1088. [Worker launch](../../src/emu/worker_emulator_controller.ts#L310) [Framebuffer presentation](../../src/core/gpu/webgpu/framebuffer.ts#L2304) [Canvas transfer API](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/transferControlToOffscreen)

The emulator has separate GPU readback paths for guest VRAM accesses. The software display also decodes pixels already present in guest memory when the GE cannot supply a matching display surface. A developer screenshot captures the currently visible canvas on demand. [GPU readback](../../src/core/gpu/webgpu/readback.ts#L346) [Software display](../../src/core/display.ts#L191) [Screenshot entry point](../../src/app.ts#L1401)

## A/B measurement

Replayed 600 guest vblanks from the European Moa Therma White checkpoint at guest vblank 5,461 on headless macOS WebKit. Used split workers, Wasm, a mobile viewport, xBRZ texture reconstruction, and no display filters. In the experimental run, skipped the final GPU canvas output and kept the display latch, frame accounting, pacing, and GE rendering active. Compared guest vblanks per second in turbo because the experimental page draws no image to the visible canvas.

| Internal resolution | Output presented | Output skipped |
| --- | ---: | ---: |
| 2× | 95.41–98.75 vblanks/s | 108.24–110.11 vblanks/s |
| 4× | 88.86–91.04 vblanks/s | 104.16–107.81 vblanks/s |

This demonstrates a cost from presenting and compositing the 4× output on this Mac. The experiment removes both the final GPU canvas pass and the browser's composition of that output, so the two costs cannot be assigned separately. Forcing the visible canvas to `rgba8unorm` at 4× selected the same-format path and measured 88.21–91.18 vblanks/s across four warm replays. The format override stayed in the benchmark. The physical iPhone was visible over Wi-Fi but the remote Inspector failed before targeting a tab. The cost on the phone remains unmeasured. [Preferred WebGPU canvas format](https://developer.mozilla.org/en-US/docs/Web/API/GPU/getPreferredCanvasFormat)

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
