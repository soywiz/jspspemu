# Reduce render load sooner when automatic graphics detects slowdown

## Problem

WipEout Pulse fell to 18 presented FPS on a physical iPhone using fixed 2× rendering. A later run briefly recovered after a pause. The measurements establish a slowdown, while device temperature and thermal state remain unknown. In automatic mode, the existing ladder also waited through a full 4× stage that only turned off FSR. When the game image fell below the renderer's FSR threshold, that stage did not change the workload. FXAA stayed enabled even at 1×.

## Change

Use the same presentation sizing rule as the WebGPU renderer to determine whether FSR is active at the current scale. On sustained slowdown, skip the filter-only stage when FSR is already inactive. Preserve the FSR-first order when FSR is active. The 2× and 1× automatic levels disable FXAA along with FSR. The selected manual filter settings remain available when leaving automatic mode.

## Verification

- A reproduction feeding steady 18 FPS and inactive FSR originally reached the second 4× stage. The updated state reaches 2× and disables both automatic filters. The unit regression also covers a further decrease to 1×.
- Played the bundled Cube demo in headless WebKit with a 668-physical-pixel portrait render area and in Chromium with a 1,306-physical-pixel render area. Injected the same 18 FPS counters at the automatic policy input. WebKit reached 2× at 5.81 s and 1× at 10.77 s. Chromium first disabled active FSR at 5.52 s, then applied 2× and 1× at 10.56 s and 15.60 s. Both restored the manual 3×, xBRZ and FXAA settings when leaving automatic mode. The captured timings exercise the browser policy and renderer options. They do not measure temperature or frame rates on the physical phone.
- The production build passed, along with 1,824 unit tests and 15 local server checks. The first unit invocation needed the PSP fixture submodules initialized before the media tests could start.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
