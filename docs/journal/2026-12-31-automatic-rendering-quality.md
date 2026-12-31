# Adapt WebGPU rendering quality to the game's running speed

## Change

Add Automatic to the render scale selector. Each game starts at 4× with FSR and FXAA. Sustained slowdown first disables FSR, then reduces the render scale to 2× and 1×. FXAA stays enabled. The player applies each setting to the live renderer and shows the active scale. Manual choices and their saved filter preferences remain available when leaving Automatic.

The sampler uses the PSP's VBlank rate and counts actual display-buffer swaps separately from rendered images. A game with 30 unique frames per second can still advance through about 60 VBlanks per second. Interpolated frames do not count as guest output. A quality change requires three consecutive slow samples, with two settling samples after launch or a change. Pauses, hidden pages, system dialogs, save operations and fast-forward are excluded. The profile only steps down during the current launch.

## Verification

- All 1,797 unit tests, 14 server checks and the web build passed. The new tests cover the step order, full-speed 30 FPS, missed swaps, counter resets and samples across a pause.
- The bundled Lights demo started with WebGPU at 4× with FSR and FXAA in headless WebKit with an iPhone 15 Pro landscape viewport and in Chromium on macOS. A controlled telemetry run preserved 4× for a 30 FPS title at full PSP speed. Sustained low samples then sent the live renderer the expected 4×, 2× and 1× updates, with FSR off and FXAA on throughout. The UI flow reapplied manual scale and filter controls when leaving Automatic. The first demo harness attempt changed only the URL fragment and did not launch a game. Using a full navigation verified the persisted setting.
- From the same Type-0 staircase checkpoint, shared-worker WebKit retained 4× with both filters while the game returned to its normal 30 FPS cadence after the cold restore. With separate workers forced for the same fight, Automatic turned off FSR and kept the 4× scale once the running rate recovered. These runs used Apple WebGPU on the Mac. Physical iPhone performance remains unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
