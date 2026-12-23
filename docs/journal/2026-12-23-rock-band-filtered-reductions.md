# Bounded filtered reductions in Rock Band Unplugged

## Problem

The step after the projected CLUT32 strips reduces the image in 16 × 34 destination sprites. Tiles below the first band copied the entire 512-row texture because they started at nonzero V. This copied unrelated rows in the adjacent framebuffer, even though the 2:1 sprite only samples the active LCD image and bilinear neighbours.

## Change and verification

Bound wrapped RGBA8888 sprites with an exact 2:1 mapping in both axes. Preserve the two lower margin rows and the wrapped top tap. Collect the lower filter rows from resident snapshots for either wrap mode. The full copy remains available when the geometry cannot be bounded. The previous projected tile entry records the comparison with PPSSPP and Jpcsp.

The new unit test previously captured 512 rows and now captures up to row 274 plus the last wrapped row. A live 4× trace recorded 345 captures per band at 70, 138, 206 and 274 rows. Each pulled only the last wrapped row from RAM. Build, 655 unit tests, 12 player/server tests and 22 PSP graphics and filtering checks passed.

The tutorial now responds to Start and was exited cleanly. Quick Play loaded I Was Wrong. The note highway animated and accepted input at 34 FPS while the emulated clock ran at full speed. The render path still spends time on framebuffer downloads for CPU byte reads. Rock Band stays in the slow category. No visual difference is intended.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
