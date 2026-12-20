# Avoid false relocation errors on fixed-address PSP executables

## Problem and investigation

Harvest Moon: Hero of Leaf Valley (Europe) printed seven unsupported relocation errors at startup. The loader reported a fixed executable at 0x08804000, with a zero load bias, followed by ordinary SHT_REL tables. Applying a second relocation to the already linked addresses would be incorrect. The game already reached the field with these tables untouched.

[PPSSPP's loader](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/ELF/ElfReader.cpp#L862-L879) skips conventional relocation sections for prelinked binaries and non-allocated targets. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Loader.java#L454-L456) also checks whether relocation is required before processing the tables.

## Change and scope

In `src/hle/elf_psp.ts`, check the existing PSP load decision and SHT_REL target flags. Leave the unsupported relocation diagnostic for a relocatable module with an allocated target, including the target name or index. PSP-specific relocation segments and sections remain unchanged. This does not implement standard runtime SHT_REL relocation.

## Verification

The new synthetic ELF test reproduced the error before the change (375/376). It now checks the original word and diagnostic count for a fixed executable and for both types of PRX targets. The build, 376 unit tests, the isolated server check, and both `loader/bss/bss` and `modules/loadexec/loader` passed. A fresh worker Chrome boot of the same disc reduced eight errors to one missing optional PIC1 image. The letter and farm checkpoints both restored. This is a loader diagnostic fix and did not change rendering.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
