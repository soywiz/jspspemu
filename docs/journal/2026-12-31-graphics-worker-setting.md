# Expose the graphics worker layout in Settings

## Change

The graphics worker setting provides automatic, separate, and shared worker layouts. Automatic uses the existing browser and game policy. It keeps separate workers for the usual path and shares a worker for the verified WebKit releases of Type-0 disc 1 and Puyo Pop Fever. The setting is available when the player is using workers for emulation. The renderer-only benchmark link and the main-thread fallback retain their existing behavior.

An explicit `ge` benchmark URL takes priority on initial load. Choosing a layout in Settings persists it locally and clears the explicit URL override. Changing the setting while playing uses the same restart-state flow as the CPU backend selector. It captures the current state in memory, restores it after starting the new layout, and retries the previous layout with the same state if the restart fails. The restart state does not use a save slot or get uploaded to Dropbox.

## Verification

- The Settings markup check failed before the new row was added. The markup, 37 focused display and worker tests, 1,787 unit tests, 14 server checks, and the web build passed after the change.
- In headless WebKit and Chromium, Lights rendered with WebGPU through automatic, shared, separate, and automatic mode and resumed at or beyond the captured guest VBlank on each restart. The selected and occupied save slots stayed intact. The browser check also exercised the CPU backend switch, a simulated failure to start a new graphics worker, an explicit URL override, and persistence after reload. The failed restart recovered the prior worker layout and guest progress. The test contexts routed traffic only to their isolated local server.
- The automatic mode tests cover browser detection and the two existing game-specific rules. Physical iPhone performance was outside these checks.

The screenshots show the same Spanish Settings area before and after the new row was added.

![Settings before the graphics worker selection was added](images/2026-12-31-graphics-worker-setting/before.png)

![Settings showing the graphics worker selection in automatic mode](images/2026-12-31-graphics-worker-setting/after.png)

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
