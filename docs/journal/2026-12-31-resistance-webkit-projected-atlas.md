# Specialize fogged projected atlas sprites in WebKit

## Investigation

Booted the European Resistance: Retribution release (`UCES01184`) in Chromium from a fresh profile, completed the profile save and entered the first Rotterdam firefight. The new local checkpoint starts at guest vblank 12,414 with the player aiming from the window. Each split-worker comparison replays 240 vblanks with the same trigger and movement input. The default comparison uses 4× WebGPU, xBRZ textures and no screen filter. Each split-worker result below presented 238 frames.

| Headless browser and CPU | First replay FPS | Repeat FPS |
| --- | ---: | ---: |
| WebKit, Wasm, 4× | 34.60 | 41.37–42.58 |
| WebKit, JavaScript, 4× | 27.74 | 41.35–43.10 |
| Chromium, Wasm, 4× | 36.28 | 57.79–57.83 |
| Chromium, JavaScript, 4× | 41.66 | 57.77–57.93 |
| WebKit, Wasm, 1× | 39.42 | 48.04 |

The first 4× Chromium Wasm replay had a 1,574 ms vblank interval. The longest interval in a separately instrumented cold run was 178 ms, so the original pause has no confirmed cause. The WebKit Wasm run initially reached 275 ms, and the cold uninstrumented control repeat reached 169 ms. The Wasm replay generated zero JavaScript CPU regions and reported zero Wasm errors.

One traced repeat in WebKit spent an aggregate 1,097 ms waiting for 289 GE list status replies. The matching guest vblank window issued about 950 narrow VRAM reads. In that trace, 924 recorded read commands consumed 199 ms in the CPU worker, with 19 ms of corresponding work measured in the GE handler. Neither an ordered shared transport for those reads nor a trial grouping resident queue fences across presents improved the uninstrumented replay. Removing xBRZ yielded 38.80–42.35 FPS on two repeats. The unified worker completed 240 vblanks at about 28 guest vblanks per second and presented 119–121 frames. WebKit at 2× in turbo mode reached 43.27 presented FPS on its warmed replay. The tracing and turbo trials have separate browser sessions.

Timestamp samples in WebKit attributed 555 ms to 535 GE draw passes on the warmed 4× repeat and 232 ms to 534 passes in a warmed 1× repeat. At 4×, the alternating LCD targets `0x04000000` and `0x04044000` accounted for 389 ms of the sample. The main passes drew fogged and dithered meshes and fogged projected sprites with the palette atlas bounds path. These are GPU timestamp samples, with asynchronous work and guest waits measured separately.

## Change

Add the exact fogged, depth-tested projected palette sprite combination to the existing WebKit asynchronous specialization table. It retains atlas bounds in the same shader, the fixed pipeline depth state and the original draw order. Only draws with the complete matching effect mask are eligible, after the existing frame and draw thresholds. The general pipeline renders while the specialized one compiles.

Specializing the dithered magnified mesh separately produced 42.35–43.14 FPS after warmup, overlapping 42.16–43.19 FPS in its adjacent control. Adding that variant to the projected sprite trial also overlapped the projected sprite trial alone. The projected sprite trial reached 44.04–45.05 FPS against 41.53–42.43 FPS in its adjacent control. A separate trace confirmed that WebKit selected the projected sprite pipeline.

## Verification

The scheduling test fails on the previous build at the missing projected sprite request. The GPU fixture uses an ordinary atlas tile, a mirrored tile and a tile with UVs outside the atlas. It adds fog and depth testing, checks the asynchronous pipeline selection and compares all 18,432 RGB samples at 4× after the switch. The renderer fixture also fails before the change at the missing compile request. An in-sandbox Deno launch could not acquire a WebGPU adapter. The Metal-backed run used the same fixture outside that sandbox.

| Packaged 4× Wasm replay | First replay FPS | Repeat FPS | Longest repeat vblank |
| --- | ---: | ---: | ---: |
| WebKit, first candidate launch | 38.98 | 45.16–45.95 | 30.12 ms |
| WebKit, intervening published build | 37.45 | 42.24–43.02 | 33.72 ms |
| WebKit, second candidate launch | 38.40 | 44.05–44.82 | 36.58 ms |
| Chromium, candidate | 51.53 | 57.73 | 25.86 ms |

All packaged passes presented 238 frames over 240 guest vblanks with zero generated JavaScript regions and zero Wasm errors. Warm throughput improved in WebKit. The longest interval still varied across launches, and the tested route remains below 60 FPS. This is a desktop headless measurement. Installed Safari and physical iPhone performance remain unverified for this change.

The build, 1,818 unit tests, 15 serving checks, 90 Metal-backed scaled-edge GPU cases and seven PSP captures on Wasm passed. The serving suite requires loopback access. The initial focused PSP selection included an absent texture-color fixture, which was replaced with the catalog's CLUT mask case.

## Execution metadata

- Date: 2026-12-31
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
