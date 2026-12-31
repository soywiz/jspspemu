# Specialize the frequent magnified WebGPU meshes on WebKit

## Investigation

Replayed the Silent Hill Shattered Memories (ULES01352) street save with the same analog inputs, Wasm, separate CPU and GE workers, xBRZ, and presentation filters off. During a warm 4× replay, the median wait for the RGB565 download was 11.48 ms in WebKit from 266 samples and 2.44 ms in Chromium from 255 samples. WebKit at 1× measured 2.46 ms. Turning xBRZ off at 4× brought the median to 10.16 ms. The mapped download includes all earlier GPU work needed by the submission. In an isolated worker, uploads followed by a copy and map of up to 256 KiB took 1 ms or less in headless WebKit. The same copy-and-map measurement had a 0.3 ms median in Chromium.

Reading only the source columns through the synchronous canvas path did not improve throughput. The controls reached 50.17–50.23 warm FPS over 360 vblanks. Converting the requested rectangle from the RGB readback reached 49.90 FPS, and exporting the same rectangle from the packed RGB565 data through the canvas reached 49.87 FPS. The canvas prototypes stayed out of production.

The 300-vblank xBRZ trials reached 50.50–50.76 FPS in the warm controls. Reusing the reconstructed GPU textures reached 50.64 FPS, skipping work on flat blocks reached 50.76 FPS and combining the two reached 51.05 FPS. A diagnostic that skipped xBRZ at the address of the recurring GE transfer reached 51.08 FPS. The warm captures matched their controls. None of those variants entered production. A workgroup texture-load trial timed out on its first browser replay. An isolated compilation test reported a missing signed-vector conversion in the WGSL shader, so the timeout does not measure renderer performance.

An earlier GPU timestamp trace attributed most sampled draw time to targets `0x0404C000` and `0x04170000`. The former repeatedly drew lit, fogged and magnified meshes. The latter frequently drew untextured strips with the same lighting and fog state. A trial specializing only the magnified strip reached 51.59 FPS. Adding exact specializations for the three other recurring mesh and strip combinations reached 53.31 FPS warm with the same visible output in the warm capture.

## Change

Reuse the asynchronous WebKit pipeline path for lit magnified meshes and strips, and lit untextured strips with depth clamp. Match the complete effect set for each specialization. At 4× and above, the new families become eligible after 30 presentations, then use the existing draw threshold, single outstanding compile and per-family cap. Draws continue with the general pipeline until a specialized pipeline is ready.

## Verification

The extended unit test exercises all four new effect combinations, the warmup threshold, pending compilation and a mismatched effect. Before the change the test failed at the first new compile request. With the change, the four descriptors carry their exact corresponding effect masks. The build, all 1,780 unit cases, and all 14 local server tests passed. The local server suite required loopback access for its esbuild test. Five PSP fixtures for fog, lighting, mipmapping and render-target depalettization passed with Wasm and with the interpreter.

## Browser replays

The build check replayed the same 300 guest vblanks at 4× in each browser. Every run presented 297 images and reported zero JavaScript dynarec compilations and zero Wasm compilation failures. The control used the previous GPU worker with the otherwise identical build.

| Browser and run | First FPS | Repeat FPS | First peak | Repeat peaks |
| --- | ---: | ---: | ---: | ---: |
| WebKit control A | 49.30 | 50.54–50.98 | 132 ms | 29–40 ms |
| WebKit change | 51.21 | 53.14–53.25 | 132 ms | 27–39 ms |
| WebKit control B | 49.20 | 50.31 | 134 ms | 40 ms |
| WebKit turbo control | 49.14 | 50.46 | 131 ms | 40 ms |
| WebKit turbo change | 51.32 | 53.16 | 130 ms | 38 ms |
| Chromium change | 57.99 | 59.45 | 138 ms | 33 ms |

The two warm normal pairs and both turbo pairs matched pixel for pixel. The first normal capture differed across builds. The two images showed the same checkpoint and camera with differences in the snow and lighting. This capture does not establish cold visual equivalence. A separate WebKit trace recorded ten new pipelines becoming ready from presentations 30 to 69, taking 2.4–11.9 ms per promise, and recorded zero compilation errors. The hardware shader cache was uncontrolled. The game remains in `5. slow`. Installed Safari and later areas remain unverified.

A separate 4× replay of the playable MediEvil Resurrection crypt at native texture size presented 138 images in 140 vblanks in both builds. Both warm runs reached 58.98 FPS and their captures matched pixel for pixel. The first captures differed by 82,151 pixels and peaked at 156–157 ms.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
