# Avoid downloading adjacent display pages during color uploads

## Problem

After bounding sprite reads, loading the left or right RGB565 display target in Silent Hill Shattered Memories still downloaded the adjacent page. The two 480-pixel pages share a 1024-pixel pitch. The rows overlap as flat memory intervals, but their visible columns are disjoint.

## Investigation and change

- The previous padding test handled one short interval inside one row. A write spanning several rows always made that check fail. In `src/core/memory.ts`, compare the relative starting column and written width for matching pitches. Keep the existing overlap path if either edge crosses the visible area.
- Use `Memory.readDisplay` for `Framebuffer.uploadColorRows`. The upload loop consumes only the visible columns. Leaving stale data in the padding of its temporary view is safe. A later guest access still resolves pending writes.

## Verification and limits

- The new `test/memorytest.ts` case initially downloaded a page prematurely. It now checks both left and right pages and a two-byte read spanning the seam. Build, 405 unit tests, server check, 43 standalone WebGPU tests and 10 display, transfer and render-target PSP tests passed.
- Compared in the same Chrome session with the compiled overlap functions and the upload read redirected to the new pitched call. The stationary prompt went from 106 downloads and 53 color uploads in 53 frames to 66 downloads and zero color uploads in 66 frames. The remaining transfer copied data from 0x04170000 into ordinary guest RAM. Throughput stayed around 22–23 FPS.
- Walked past the crates, turned toward the car and swept the flashlight across the ground and containers. The player displayed 37–43 FPS in those views. The latest 240 display requests all found a page. No obvious shadow lines appeared in the sampled images. Keep the game in the slow group pending further performance work and investigation of an intermittent wait at the title.

## Screenshots

Same session at the first walking prompt, before any movement. Snow continues to fall. The two pages must show the same framing.

![Before, Silent Hill snowy street beside the truck](./images/2026-12-20-display-page-padding/before.png)

![After, Silent Hill snowy street beside the truck](./images/2026-12-20-display-page-padding/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
