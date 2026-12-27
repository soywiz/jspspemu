# Presentation upscaler selection and render scale shortcut

## Change

The launcher has one presentation upscaler control with Off, FSR 1, and Anime4K. The selection uses the existing preferences and applies to the running renderer. FXAA keeps its own control. F6 advances through 1×, 2×, and 4× while keeping the selected filters. A manually selected 3× advances to 4×. F9 toggles FSR 1, and F10 still cycles the four graphics profiles.

## Verification

`pnpm build` passed. Chrome checked the three selector choices and the F6, F8, F9, and F10 settings behavior. In The 3rd Birthday on localhost port 8001, F10 applied all four profiles through the GE worker. With Anime4K selected at 2×, three F6 presses changed the observed render dimensions to 1920×1088, 480×272, and 960×544. Anime4K stayed enabled throughout, and the browser reported no WebGPU canvas or validation warnings. The physical keyboard and OS can still reserve a function key before the page receives it.

### Before

![FSR toggle in the Spanish launcher settings](images/2026-12-27-presentation-upscaler-choice/before.png)

### After

![Upscaler selector in the same Spanish launcher settings](images/2026-12-27-presentation-upscaler-choice/after.png)

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
