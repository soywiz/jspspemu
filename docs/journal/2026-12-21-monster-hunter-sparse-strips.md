# Pack only referenced vertices in short GE draws

## Reproduction and diagnosis

I created a hunter in the European release of Monster Hunter Freedom Unite, saved the character and reached the first pan over Pokke Village. In Chrome with both workers and the default 4× scale, slot 1 gave 44 presentations in 5.112 s (8.6 FPS). There was one screen copy per frame and no observed canvas readbacks. The CPU worker was idle for 1,243 of 2,046 samples. The GE worker spent 577 of 2,010 samples in clipPrimitives and 276 in coarseClipMask.

A four-index strip starting at 501 copied and transformed 505 vertices. Across 12 frames, 42,468 short strips supplied 177,192 indices but visited 16,616,484 vertices, about 199 MB of records. Bounding each range as in PPSSPP's GPU/Common/DrawEngineCommon.cpp and Jpcsp's VideoEngine.getIndexedNumberOfVertexInfo helps with high starting indices. It still leaves holes between distant indices, even in our existing mesh batcher.

## Change

OptimizedDrawBuffer now gathers whole vertex records once per distinct index for draws with at most 16 indices when the source window exceeds twice the index count. Repeated indices reuse the first record. Both standalone and grouped draws preserve order and strip winding. The list remembers the original guest continuation before remapping. Dense and long draws retain the bulk copy. The limit bounds the duplicate search and the temporary array.

## Verification and risks

- A failing regression in test/gpuTest.ts copied 6,072 bytes for five indices. It now copies 48, preserves the repeated vertex, continues an odd strip and reads the next triangle correctly. A second regression covers sparse byte and short indices after a dense mesh.
- Build, 467 unit checks, two player/server checks, 53 standalone WebGPU checks and 28 PSP graphics cases passed.
- The same slot gave 105 presentations in 5.102 s (20.6 FPS), 305 vertical blanks and 5.104 s of guest time. A preliminary standalone-only run gave 22.9 FPS. The camera moves and frame counts vary between runs.
- Thousands of separate draws remain per frame. The first pan does not cover hunting quests or multiplayer.

## Screenshots

Chrome at 4×, slot 1 in Pokke Village shortly after restore. The moving camera reaches slightly different positions in each run.

![Before, Monster Hunter Freedom Unite village panorama](./images/2026-12-21-monster-hunter-sparse-strips/before.png)

![After, Monster Hunter Freedom Unite village panorama](./images/2026-12-21-monster-hunter-sparse-strips/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
