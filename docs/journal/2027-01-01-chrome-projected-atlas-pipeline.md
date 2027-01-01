# Specialize the projected palette atlas pipeline in Chrome

## Investigation

An initial sweep on `b3b72955` replayed eight local games at 4× in Chrome with split CPU and GE workers, xBRZ, and demand-only Wasm. Resistance: Retribution hit a 1.65 s cold VBlank in Rotterdam. In longer repeats the same scene presented about 58 FPS early and 42–43 FPS in its last two 60-VBlank windows. The cold outlier did not recur in the adjacent runs. A separate traced run confirmed increasing GPU queue and upload-map waits late in combat even while sampled geometry preparation fell. The durations include overlapping work. At 1×, 2× and 3× the same route stayed near full guest speed after startup.

Deferring the optional linear mesh pipeline, using queue uploads, grouping more submissions under a fence, and disabling xBRZ did not recover the lost 4× throughput. Trying the existing dynamic effect path with exact specializations improved the steady run, while its general shader alone slowed it further. One first launch of the dynamic path had a 650 ms interval during overlapping GPU maps and an asynchronous shader request. Changing only the projected atlas specialization recovered full speed. Isolating dithered strips or through sprites left the late slowdown in place.

## Change

Allow the existing exact fogged, depth-tested projected palette sprite specialization on the Chrome renderer at 4×. Require the exact effect mask, 60 presentations and 40 matching draws before requesting it. Use the existing shader module and preserve the original pipeline state. The generic pipeline continues drawing while the specialized one compiles. The specialization and linear mesh requests share the existing in-flight gates.

## Verification

The focused unit regression fails on the previous build at the missing async request. It checks the warmup and scale gates, excludes extra framebuffer feedback or missing atlas bounds, and checks reuse of the shader module, the depth state, and the complete effect mask. The WebGPU fixture exercises ordinary, mirrored and out-of-range palette coordinates in both renderer paths, with fog and depth testing enabled. All 18,432 RGB samples were identical before and after the switch in each path. The build, 1,832 unit tests, 15 local server checks, 91 WebGPU edge checks and six PSP graphics fixtures on Wasm passed.

| Chrome replay at 4× | Control FPS after the first 60 VBlanks | Updated FPS after the first 60 VBlanks | Longest updated VBlank |
| --- | ---: | ---: | ---: |
| Resistance, 420 VBlanks, two alternating pairs | 50.28–50.33 | 60.23–60.25 | 228.51 ms |
| Resistance, repeated with Chrome's shader disk cache disabled | 50.19 | 60.26 | 220.57 ms |
| WipEout Pure, 360 VBlanks | 54.25 | 54.37 | 106.91 ms |
| Juiced 2, 360 VBlanks | 58.61 | 58.28 | 169.41 ms |

Each pair replayed the same local game state and input with a fresh browser session. The last two Resistance windows went from 41.85–42.86 to 58.62–60.05 FPS across the three moving comparisons. Each presented 418 images over 420 guest VBlanks. The instrumented run recorded a 6.57 ms request for the newly selected shader. The earlier 1.65 s cold outlier did not recur in the controls, so its cause remains unverified. All games reported zero JavaScript dynarec compilations and zero Wasm compilation failures.

The final game captures vary between repeated controls. A separate Resistance replay without input differed in 1,196 pixels across the full browser image. In 1,127 of those pixels, every RGB channel differed by at most two byte values. The captured camera pose and scene were visually comparable. The deterministic GPU fixture provides the byte-level comparison of the two sprite paths.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
