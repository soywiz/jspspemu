# Read a settled VFPU condition directly from a linked block

## Problem

The Spider-Man 3 worker was crossing from Wasm into JS to read a VFPU condition that it had already stored for branches. A local probe counted 732,096 CC calls in 21 vblanks. The PSP case `cpu/vfpu/vbranch_hazard` distinguishes branches from MFVC. With no intervening instruction the latter sees 00, then 31 with one gap or three.

## Change

In `src/core/cpu/cpu_wasm_blocks.ts`, MFVC can copy the condition from the same scratch word as the branch if a preceding instruction within the block rules out an immediate comparison. Retain the PC-aware helper at entry, in delay slots, immediately after VCMP and for the other control registers. Enabling another writer of CC in linked code will also require updating the scratch word. MTVC still ends the block.

## Investigation

A profile also counted 695,947 transforms in 17 vblanks, typically two matrices sharing an input column. I tried specializing four-row products on cloned registers. The aligned-only version took about 9.1 vs 11.6 ms per 200,000 transforms. Supporting the general register layouts reduced the advantage to 10.8 vs 11.5 ms. I kept the original math to avoid a second implementation for such a small gain.

## Checks

- Before the change the new worker assertion recorded two CC reads and one source prefix read. Only the prefix now reaches JS. The adjacent-compare test still sees the previous condition. Build, 485 unit tests, both player checks and 33 PSP VFPU cases on each of JS, interpreter and Wasm passed.
- A fresh slot 2 load at 4× gave 50 CC calls in 25 vblanks. The first run presented 114 frames in 5.102 s, and 115 in 5.101 s with heavy attack held. A second comparison toggling only this optimization on/off/off/on presented 87, 87, 86 and 84 frames in four 4.1 s intervals. Host crossings fell substantially. There is no separate FPS gain established for this last change.
- I rebuilt the two workers with the two relevant source files from 16ff4cde as a control. Five clean page starts, each loading the same slot 2 and measuring 5.1 s at 1920 × 1088, yielded 59 / 96 / 96 / 67 / 96 presents in old / current / current / old / current order. The four changes together made a difference (12.3 to 18.8 FPS in those windows). The initial uninterrupted session on 16ff4cde already managed about 16 FPS. This is still a slow game.

## Screenshots

At 4× after loading the same tutorial slot. A thin vertical mark near the middle of the carpet remains visible in both captures.

![Before, Spider-Man 3 first opponent waiting by the red carpet](./images/2026-12-21-spider-man-settled-cc/before.png)

![After, Spider-Man 3 first opponent waiting by the red carpet](./images/2026-12-21-spider-man-settled-cc/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
