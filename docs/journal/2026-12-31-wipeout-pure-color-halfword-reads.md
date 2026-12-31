# Trace halfword color reads in WipEout Pure

## Reproduction

Replayed the European Vineta K FEISAR grid at guest vblank 4,283 on `214bf0fd`. The browser loaded the local CHD and replayed the same acceleration input. Headless WebKit and Chromium used dedicated Wasm and GE workers, WebGPU at 4×, xBRZ textures, device pixel ratio 1, and FSR, FXAA and frame generation disabled. The updated control presented 296 frames across 300 guest vblanks in each pass. WebKit reached 43.9–44.6 FPS on first restore and 48.6–49.2 on repeat. Chromium reached 52.1 FPS on first restore and 54.7 FPS on repeat. Desktop WebKit measurements cover the opening stretch.

## Color rows

The halfword reads at `0x04130380` and `0x0412059a` can both sample an RGBA8888 target at `0x04110000`. They read rows 128 and 65, respectively. Some of those addresses also alias translated depth. A prototype let aligned halfword reads reuse the existing color row maps, including the byte that mirrors stencil. In one isolated verification, all 178 mapped samples matched the four bytes downloaded from their same immutable GPU snapshot. The mocked regression covered both halves of a pitched color word, alignment, padding and a newer overlapping CPU byte. It failed before the prototype. All 310 focused GPU unit cases, 1,819 full unit cases, 15 serving checks, 40 WebGPU restore cases and five PSP fixtures on each CPU backend passed with the prototype.

The 210-vblank instrumented repeat reduced `drawImage` time from 1.01 to 0.63 seconds and reached 49.2 FPS against 44.9 on the control. Uninstrumented warm samples were 47.0–51.3 FPS with the prototype. Chromium stayed near 54.4–54.7 FPS. Using only rows whose map had already completed produced 48.9 and 49.8 warm FPS against 49.1 for the paired WebKit control. Each first replay of that comparison produced the same screen pixels as the control. A first trace stopped on a renamed bundle identifier. A second trace still referred to coordinates removed by the refactor and interrupted a GE command. The corrected trace and the separate same-snapshot comparison supplied the readback measurements.

The two color staging buffers were busy 67 times in one warm trace, with 65 misses on 141-row snapshots. A third buffer reduced busy submissions to 11 and raised the number of staged copies from 248 to 392. Warm FPS fell from 49.9 to 47.1. A separate prototype prioritized the largest recently sampled extent. It prepared 137 of the 141-row snapshots in the warmed window and reduced total staged copies to 213, with warm FPS of 46.4. The timing ranges and the extra work leave the halfword prototypes outside the renderer.

## GPU pass timing

In separate 140-vblank warm timestamp runs, each sampled window contained about 316 command buffers. The timed GE render passes summed to 229 ms at 4× and 86 ms at 1×. The two display targets accounted for 178 ms at 4× and 43 ms at 1×. The snapshot packing passes took 14.5 and 22.0 ms, respectively. The query totals describe the sampled submissions. The timing runs presented 136 frames at 40.3 and 47.5 FPS. The display passes provide a larger measured target for high-resolution gains than the snapshot packing pass.

A separate shader trial used a color-only fragment output on passes with depth comparison set to `always` and depth writes disabled. The initial prototype reused a name from the lighting shader and failed the Deno WGSL validation. After renaming the helper, all three trial shader forms validated. The first 300-vblank WebKit restore reached 29.6 FPS and included a 2.68 second interval. Its paired control reached 44.4 FPS with a 127 ms maximum. Warm repeats reached 48.0 and 48.9 FPS, respectively. The final captures differed, and same-build replays also showed scene differences during the countdown. The shader trial remains in the diagnostics.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
