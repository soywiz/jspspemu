# Share immutable palettes between repeated GE loads

## Diagnosis

During eleven frames of The Warriors the GE issued 15,444 loads of 64 bytes and 55 of 1,024 bytes. Each took a fresh 2 KiB snapshot. Comparing only the last palette found 1,287 matches. Looking back by source address found 15,105 byte-identical complete snapshots. [Jpcsp reads the loaded entries](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L1373-L1427) and [PPSSPP accounts for extended palette bytes](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/TextureCacheCommon.cpp#L470-L490). The same address alone cannot establish that the full palette is unchanged.

## Change and risk

For successive CLOADs of the same size, the suffix remains constant. Check the loaded prefix against a previous snapshot from the same address before sharing it. A different length or a restored palette starts a new run. Invalid or short reads still zero missing bytes in the prefix. The host cache holds at most 512 snapshots per CLUT and stays outside persistent state. Restoration makes a private copy to protect earlier snapshots. Future code that edits the current palette in place would break the unchanged suffix invariant.

## Verification

- Before the change two regressions failed on snapshot identity and duplicate palette offsets. The tests now cover interleaved addresses, changed bytes, a larger load followed by a smaller one, a zero load, restoration and the actual decoded colors. The repeated palette requires no second renderer check.
- Build, 434 unit tests, server check, 10 PSP CLUT, mipmap and texture cases, and 50 standalone GPU tests passed.
- Compared compiled CLOAD methods in the same Chrome worker at 2×. The largest transfer fell from 13,134,576 to 11,066,528 bytes. Its final GPU submission reported 392 texture checks covering 4,501,792 bytes, down from about 1,390 checks. The two samples presented 122 frames in 5.103 s and 127 in 5.116 s. This view still falls short of 30 FPS.

## Screenshots

The scene retains the colors of the signs, wall, ground and clothing.

![Before, The Warriors camera tutorial in Coney Island](./images/2026-12-20-reuse-ge-palette-snapshots/before.png)

![After, The Warriors camera tutorial in Coney Island](./images/2026-12-20-reuse-ge-palette-snapshots/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
