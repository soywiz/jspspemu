# Full-frame xBRZ and three graphics profiles

## Change

The presentation upscaler offers Off, FSR 1, Anime4K and xBRZ. FSR 1 is the default when no preference has been set. F10 cycles 1× Anime4K, 1× xBRZ, and 4× FXAA with FSR 1. Both 1× profiles reconstruct a 960×544 visible image from a 480×272 scanout. The existing xBRZ compute shader processes the opaque LCD image outside the GE texture pipeline.

## Verification

`pnpm build` passed. Four WebGPU presentation tests passed on Deno, including distinct filter output, rejection of stride padding, and BGRA channel order. A Chrome session opened The 3rd Birthday at localhost port 8001 and verified each F10 profile, including the wrap back to Anime4K. Fresh settings selected FSR 1, and an explicit Off survived a reload. The two 1× profiles had 1024-pixel canvas pitch, including the 64 pixels cropped from display. The first browser assertion used the visible width for the backing canvas. Checking pitch and visible width separately matched the renderer's allocation. Chrome reported zero WebGPU format or validation warnings.

The comparison uses the same frozen autosave notice, viewport, 1× GE rendering, and disabled FXAA. The new profile changes how thin text and diagonal lines are reconstructed. FSR remains subject to its viewport size threshold.

### Before

![The 3rd Birthday autosave notice with 1× Anime4K](images/2026-12-27-screen-xbrz/before.png)

### After

![The same frozen game frame with 1× xBRZ](images/2026-12-27-screen-xbrz/after.png)

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
