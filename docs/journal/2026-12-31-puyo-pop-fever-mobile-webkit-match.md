# Measure Puyo Pop Fever during a match in WebKit with mobile settings

Booted the local European release and played the opening of the WakuWaku Course stage 1 match. Used headless Playwright WebKit on macOS, the landscape iPhone 15 Pro viewport and touch profile, split CPU and GE workers, Wasm, 2× WebGPU and xBRZ. The viewport and input profile emulate the mobile layout. The CPU and GPU still belong to the Mac.

## Verification

- The uninterrupted match from guest VBlank 2470 to 3190 presented 719 frames in 12.001 seconds, or 59.9 FPS. The longest guest VBlank interval was 28.32 ms. The two boards advanced with movement, rotation and drop inputs.
- Restored the same checkpoint in separate fresh browser contexts. At 2×, the longest guest VBlank interval was 315.04 ms in the initial restore and 77.28–77.92 ms in two repeats. Native 1× rendering without xBRZ gave 78.98 ms in the matched repeat. Every repeat again presented all but one guest frame. Excluding the first second, the initial restore averaged 60.0 FPS. No run compiled a JavaScript dynarec region or reported a Wasm failure.
- A separate instrumented 2× restore recorded an 83.86 ms first interval, with 41,846 interpreted guest instructions, 22 compiler requests and 27.8 ms of cumulative CPU-side GE waits. These activities can overlap. The trace did not reproduce the 315 ms interval, so it cannot identify the cause of that outlier.

A follow-up alternated the split and shared CPU/GE worker layouts in four fresh WebKit contexts at 2× and xBRZ. The largest interval was 75.16–78.70 ms with split workers and 63.88–65.18 ms when shared. The two layouts produced approximately 59 FPS over the cold 240-VBlank window. The split runs presented 239 images, and the shared runs presented 238. The results link part of the initial interval to worker layout. The throughput and presentation counts do not support changing the default for this title on the basis of these Mac runs.

The texel-clamp build presented the same 719 images in two further 720-VBlank runs. One reproduced a 319.02 ms interval at the second VBlank, after a 79.20 ms first interval. Six subsequent traced launches measured 77.28–80.38 ms at the first VBlank and did not reproduce the longer second interval. In those traces the CPU spent 25.10–27.04 ms in measured GE waits during the first interval. The compiler worker emitted 22 batches with a maximum individual emission interval of 2.68 ms and a maximum individual compile interval of 4.42 ms. Work overlaps between workers. The recurring first interval includes both CPU and GE activity, and the isolated second-interval stall still needs a matching trace.

Six more 720-VBlank runs on the joined-strip fix presented 719 frames each. The traced first intervals were 75.24–78.38 ms. Two runs had later intervals of 131.80 and 136.48 ms, containing CPU waits of 120.96 and 124.14 ms for `sceGeDrawSync`. The latter interval contained 0.08 ms of Wasm emission and 0.12 ms of Wasm compilation. The timed WebGPU methods did not account for the longer intervals. The request, list completion and reply timings still need to be correlated to explain the waits.

A trace that logged only slow waits separated delivery from work on the GE worker. In a split-worker control, a 137.64 ms frame contained a 124.40 ms `sceGeDrawSync` wait. The port took 123.84 ms to deliver the request and the GE replied within 0.44 ms of delivery. In a trial that notified the GE through shared memory after posting each draw wait, a 137.38 ms frame contained a different 123.46 ms wait. That request arrived in 0.22 ms and took 123.04 ms to complete on the GE. The extra notification did not improve the typical first interval, which was 77.86–78.86 ms in four surrounding controls and 79.10–79.62 ms with the notification. Every replay in the comparison presented 1,199 images in 1,200 VBlanks. The notification stays outside the player because the comparison showed no sustained cadence benefit.

Another split-worker trace measured a 126.14 ms delivery interval. The preceding stall-address update occupied 125.58 ms on the GE worker. The render call logged during that update took 0.78 ms near the end. On the first draw wait after restore, the GE spent about 8.5 ms in a render call before it could receive the message. These intervals include time that the host may spend scheduling the worker.

## Change

The tested European disc `ULES00294` now selects a single CPU and GE worker on WebKit by default. This removes the message round trip between workers for the game's frequent draw syncs. Explicit worker layout settings still take precedence.

In four 1,200-VBlank replays at 2×, the single-worker layout presented 1,196–1,197 frames in 20.05–20.06 seconds. The longest interval was the first, at 52.54–64.74 ms. Split-worker controls presented 1,199 frames, with 77.86–79.24 ms first intervals and intermittent later gaps up to 141.70 ms. The single-worker runs presented two or three fewer frames over the whole window. The first 60 VBlanks account for most of the difference. Two replays missed additional presentations later. Sustained cadence was near 60 FPS in both layouts.

The regular browser entry point chose the combined worker by default and used separate workers when split mode was requested. In a paired 360-VBlank restore at 4×, the first interval changed from 80.86 to 68.52 ms, with 359 and 357 presented frames respectively. At 2× it changed from 75.08 to 63.00 ms with the same presentation counts. Both layouts reached the same boards and scores with the repeated rotation and drop inputs. All measured WebKit runs used the Wasm backend and reported zero generated JavaScript regions and zero Wasm failures. The tests used the iPhone landscape viewport on macOS, with performance on physical iPhone hardware still unverified.

The player regression failed before changing the default and passed afterward, with all 36 focused display and worker tests passing. The web build, 1,786 unit tests and 14 local server tests passed. Chromium with its native user agent continued to use separate workers. It presented 359 images in 360 VBlanks in one matching replay with a 281 ms initial interval. The bundled Lights demo loaded with WebGPU in both browsers and passed the savestate dialog and overlay checks.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
