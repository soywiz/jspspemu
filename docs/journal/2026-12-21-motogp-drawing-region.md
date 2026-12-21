# MotoGP keeps its race palettes outside the drawing region

## Problem

After a normal race load the Jerez pit building and trackside signs were green and black. The HUD lost the white position display and the red background of the start prompt. The underlying textures and CLUTs initially loaded correctly.

## Investigation

Avoiding unnecessary downloads of the right margin improved performance but the colors stayed wrong. From a Yamaha selection save, the palette word at row 250, column 490 went from `ff242b36` through `998b198b` to `80000000` during the loading fade. The last sixteen rows survived. The game used a 512-pixel pitch and a wide strip extending to column 496. Its scissor ended at 511 while REGION2 ended at 479. A subsequent DMA copied the entire page, including the overwritten palette.

PPSSPP at `cde820ca` intersects the inclusive REGION2 and SCISSOR2 ends in `GPU/Software/BinManager.cpp` and `GPU/Common/DrawEngineCommon.cpp`. Jpcsp at `00ac4d6d` decodes the region and scissor registers separately in `VideoEngine.java`.

## Change

Use the effective right and bottom edges for WebGPU draws, depth rows, GE pending color ranges and the direct VRAM strip paths. Keep the existing defaults for uninitialized registers and conservative tracking for wrapped sprites. Changing the raw scissor getters also changed the estimated height of a temporary target from 272 to 64 rows in a unit test. The target estimator still needs the two separate register values.

## Verification

The new regression checks first reproduced a changed padding word and a spurious pending write. They now cover both inclusive ends, the first excluded pixels, a full VRAM download and a later deliberate write in the right margin.

Chrome with both workers at 4× preserved `ff151515` and `ff242b36` in rows 245 and 250 after loading Jerez. Holding Cross produced 162 software display updates and 306 vblanks in 5.11 seconds. The game still transfers a page to system RAM once per update. A save taken after the original corruption already contains damaged palette data. Restart the race from the menu to reload it.

The build, 467 unit cases, two player checks, 54 standalone WebGPU cases and 52 selected PSP graphics tests passed. Tested coverage includes clipping, CLUTs, render targets, strips and block transfers. Narrow sprites that wrap over the pitch still use conservative write tracking.

## Screenshots

Chrome at 4× from the same slot 2 Yamaha selection. Four Cross presses enter Jerez and stop on the grid. The gear indication varies with capture timing. Compare the left pit wall, the position text, the speedometer and the red prompt.

![Before, MotoGP Jerez grid and grandstands](./images/2026-12-21-motogp-drawing-region/before.png)

![After, MotoGP Jerez grid and grandstands](./images/2026-12-21-motogp-drawing-region/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
