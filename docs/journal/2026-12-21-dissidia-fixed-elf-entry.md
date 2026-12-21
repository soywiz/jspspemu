# Start fixed PSP executables with a zero ELF entry

## Failure

Dissidia 012 (ULES01505) stopped with "Invalid PSP export size". The ELF is ET_EXEC with e_entry zero. The first segment requests 0x08804040. Treating the zero entry as a relative address moved the image to 0x08804000. The absolute export pointer at 0x089c51e0 then selected a five-word import in a sixteen-byte export region.

## Investigation and fix

An isolated browser probe that kept the segments at their requested addresses parsed all six system exports but tried to execute address zero. Looking up the module_start export (0xd632acdb) yielded 0x08804040. Using both changes reached the autosave prompt and then the profile menu.

[PPSSPP's loader](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/ELF/ElfReader.cpp#L625) places ET_EXEC at its fixed address and [uses module_start for a zero entry](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceKernelModule.cpp#L2690). [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Loader.java#L414) also handles relative SDK executables. Use the first load segment to distinguish them when e_entry is zero. PRX placement, nonzero entries and the export bounds checks remain unchanged. After reading system exports, substitute the start function if the resolved entry is still zero.

## Verification

A synthetic executable reproducing the 64-byte offset failed with the same exception before the fix. Its startup thread now enters the exported address and finds the expected instruction there. Build, 531 unit tests, four server checks and 13 loader and module PSP fixtures passed. Tested the European disc in Chrome with both workers. Mixed-address images and binaries lacking both a valid entry and a start export remain unverified.

## Screenshots

Cold boot on the same Chrome profile at 4× after 4.4 seconds without PSP input. The first build stopped in the loader. The second reached the in-game autosave notice.

![Before, Dissidia 012 startup](./images/2026-12-21-dissidia-fixed-elf-entry/before.png)

![After, Dissidia 012 startup](./images/2026-12-21-dissidia-fixed-elf-entry/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
