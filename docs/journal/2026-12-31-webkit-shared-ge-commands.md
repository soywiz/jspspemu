# WebKit shared memory for synchronous GE commands

## Problem

The CPU worker spent much of a 4× WipEout Pulse replay waiting for GE enqueue and stall requests to enter the graphics worker. The existing atomic notification after posting an ordered port message still depended on WebKit dispatching the message. See [the worker wait measurements](2026-12-31-webgpu-ge-submission-and-worker-waits.md).

## Change

When the WebKit GE worker can use `Atomics.waitAsync`, the CPU can publish an enqueue or stall request and up to 16 dirty VRAM ranges in the existing shared mailbox. The mailbox records the last posted port message. The GE worker runs the request after that message finishes, using the same list processor and synchronous reply as the port. The port carries requests before the renderer is ready, requests with larger VRAM payloads, and other command types. Chromium continues to use its existing transport.

## Measurements

The physical iPhone 16e replay used WipEout Pulse UCES00465 from guest VBlank 5461, in split WebGPU and Wasm mode at 4× with FSR and FXAA off. The host-instrumented prototype and control ran the same 120-VBlank interval.

| Warm sample | Presented FPS | Longest present interval | CPU waiting on enqueue | CPU waiting on stall |
| --- | ---: | ---: | ---: | ---: |
| Ordered port control | 14.5 | 199.7 ms | 1,942.8 ms | 4,105.1 ms |
| Shared mailbox prototype | 15.6 | 82.3 ms | 126.4 ms | 5,696.1 ms |

The prototype reduced cumulative enqueue wait and the longest visible gap in the warm sample. The corresponding longest cold gap was 274.5 ms, versus 254.7 ms in the control. Stall waits increased, and the frame rate at 4× remains below real time. Cold and warm samples represent one replay each. The physical-device values apply to the instrumented prototype.

Safari on the physical phone entered the interactive race again after the ngrok bandwidth error. The scoped HTTPS preview served a 64-byte request as HTTP 206.

## Verification

- The production build, all 1,812 emulator unit tests, and all 15 web server tests passed. The new case verifies port ordering, the fallback before receiver startup, unsigned enqueue values, signed stall addresses, and dirty VRAM ranges.
- Four Wasm PSP autotests passed. These covered GE queue and context, render-target copy, and line primitives.

- Headless replay compared the production patch with its parent commit over 420 guest VBlanks at 4×. WebKit delivered 55.9 FPS cold and 59.6 warm with the patch, versus 56.6 and 59.6 in the control. Chromium delivered 58.9 and 59.7 FPS with either build. Every replay recorded zero JavaScript dynarec compilations and zero Wasm compilation errors.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
