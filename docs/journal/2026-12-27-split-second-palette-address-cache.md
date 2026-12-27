# Share decoded textures across equivalent palette loads

## Problem

In the Airport Terminal race, Split/Second loaded palettes from many guest addresses for the same indexed texture. A decoded texture occupied a separate cache entry for each palette address even when the captured palette bytes were identical.

## Change

Key the current texture by the source image address and the RGB or RGBA mode. Validate the captured pixel and palette bytes and the decode settings as before. Different palettes can still use separate decoded versions under the existing memory budget.

## Verification

- The new unit regression fails on the previous code when the same palette is loaded from a second address. It reuses the first GPU image on the revised code and verifies both sets of colors when a third palette has different bytes. It also checks reuse after submission.
- All 689 unit tests, 12 server tests and 69 WebGPU edge tests passed. Seven PSP autotests covering palette addressing, masks, offsets, shifts and texture sampling passed.
- Four eight-second Chrome replays alternated address-based and content-aware palette reuse from the same 4× driving checkpoint. Uploads fell from 11.4–11.9 to 2.9–3.0 per presented image. The uploaded atlas area fell from 356,000–366,000 to 43,800–46,100 pixels per image.
- Enlarging the decoded-version cache from 24 to 64 MiB had previously left uploads per image unchanged. That cache peaked at 3.9 MiB in those runs. Palette reuse reached about 5.3 MiB in the same scene.
- The game presented 22.6–24.4 FPS with address-based reuse and 22.3–22.5 FPS with content-aware reuse in the instrumented runs. The measured improvement is in decoding and uploads. Split/Second remains in the slow category.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
