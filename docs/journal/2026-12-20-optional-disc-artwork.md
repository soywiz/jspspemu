# Read the two optional disc images independently

## Problem

After [checking fixed ELF relocations](./2026-12-20-fixed-elf-relocation-diagnostics.md), a fresh Hero of Leaf Valley boot still raised a missing node error for `PSP_GAME/PIC1.PNG`. The loader also skipped an existing background whenever the icon read failed first. Ignoring errors around both reads together would preserve the missing background.

## Change

Look up each image separately in the mounted ISO, skip absent, directory and zero-length entries, and only read artwork when its signal has subscribers. Copy the data before dispatch to keep worker buffer transfers isolated. A read failure for an existing file still warns and cannot prevent the next read. PBP handling and required disc files have not changed. [PPSSPP requests the images independently](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/UI/GameInfoCache.cpp#L903-L917) and [Jpcsp allows a missing background](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/GUI/UmdBrowser.java#L553-L572).

## Verification

- With the bundled cube disc and an extra background entry pointing at known bytes, the previous loader only emitted the reset event. The test now receives a 472-byte payload too. This exercises the emulator signal, not PNG decoding.
- Build, 377 unit tests, the isolated server check and all six UMD integration cases passed. A repeat Chrome worker boot of the European disc showed zero errors. Slot 2 restored the farm and the counter showed 28–30 FPS over six one-second samples.
- The separate gameplay check covered the title, opening letter at 1×, 2× and 4×, name entry, first morning, analogue movement with I/J/K/L, entering a farm building and returning outside. Direction keys alone did not move the character. The HUD, dialogue frames and character models rendered throughout the sampled scenes. No additional rendering change was indicated by this run.

Moved the image from the visual issues folder to `ingame`. The original artifact report had no specific scene to reproduce. Later scenes, in-game saving and sound still need review.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
