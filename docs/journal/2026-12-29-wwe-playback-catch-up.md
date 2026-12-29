# Keep WWE 2006 on pace after a slow frame

## Investigation

The European WWE SmackDown vs. Raw 2006 exhibition checkpoint presents 240 frames every 480 guest vblanks. At 4× on Apple WebGPU, Chrome needed about 9.45 seconds and WebKit about 10.4 seconds to play an eight-second sample. Each replay restored the same checkpoint and discarded the first 60 vblanks before measuring.

A separate Chrome trace showed that a recurring long frame could move the host clock more than 32 ms behind. The emulator rebased its offset over 120 times in eight guest seconds and discarded about 1.7 seconds of recoverable time. With a 64 ms window, the same route incurred one or two substantial rebases and recovered that time. PPSSPP also allows a bounded delay before rebasing its frame throttle. [PPSSPP frame throttle](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/HLE/sceDisplay.cpp#L625-L633)

## Change

Keep up to 64 ms of recoverable delay while frame pacing is active. Apply the same limit when the CPU runs and when it enters idle. The idle clock outside playback still caps the delay at 32 ms. Guest timer deadlines and the permitted playback lead stay the same.

## Verification

The clock regression first failed because the old limit made the CPU wait while it was still recovering. It also checks that a guest timer fires at its deadline during recovery and that idle outside playback keeps its 32 ms cap. The build, 1,501 unit tests and 14 serving checks passed. Seven PSP fixtures passed with both Wasm and the interpreter across display, thread scheduling, audio and MPEG.

Headless browser replays used the dedicated Wasm backend and disabled FSR, FXAA and frame generation. All runs presented 240 measured frames and generated zero JavaScript regions and zero Wasm failures.

| Browser and mode | Size | Delay window | Measured FPS |
|---|---:|---:|---:|
| Chrome | 4× | 32 ms | 25.39–25.43 |
| Chrome | 4× | 64 ms | 29.98–30.01 |
| WebKit | 4× | 32 ms | 22.83–23.29 |
| WebKit | 4× | 64 ms | 25.92–26.74 |
| WebKit final build | 4× | 64 ms | 26.75–27.94 |
| WebKit | 4× | 96 ms | 25.38–26.82 |
| WebKit turbo | 4× | Bypassed | 26.73 |
| WebKit | 1× | 64 ms | 23.25–23.83 |

Final canvas captures matched byte for byte between the warm runs at 4× within each browser. Extending the window to 96 ms brought no repeatable gain. The 95th-percentile guest vblank interval stayed around 49 ms in Chrome and 54–57 ms in WebKit. Turbo at 4× and the trials at 1× also stayed below 30 FPS in WebKit.

An instrumented turbo replay of the final build took 8.56 s in WebKit and 7.34 s in Chrome. The CPU worker spent 2.50 s waiting for GE stall-address updates in WebKit and 0.85 s in Chrome across roughly 23,500 waits in each run. GE enqueue waits took 0.63 s and 0.91 s respectively. The measurements capture the worker round trip and its work together. WWE remains in `5. slow` while the WebKit result is below 30 FPS.

A scratch WebKit build let the GE offer shared stall updates for 2 ms and poll for up to 32,768 iterations, compared with the production limits of 1 ms and 8,192 iterations. About 550 more updates stayed on the shared path. Two turbo replays still spent 2.54–2.55 s waiting for updates and reached 26.91–27.31 FPS, compared with 28.03 FPS in the instrumented production run. The first final image matched byte for byte. The change did not improve throughput and stayed outside the shipping path.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
