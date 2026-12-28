# Expose live resident libraries through LoadCore

## Changes

- The original and 6.60 LoadCore control-block queries return one stable guest kernel address. Its 128 resident-library buckets contain headers derived from the validated tables of loaded PSP modules. The firmware's library-name hash and per-bucket lists handle collisions. The block also tracks the live module list, tail, count, and secondary ID. Unloading releases the corresponding library nodes and refreshes the buckets. [uOFW LoadCore layout](https://github.com/uofw/uofw/blob/master/include/loadcore.h) · [Firmware NID mapping](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c)
- PPSSPP returns a persistent block with empty buckets and Jpcsp leaves the query unimplemented. This implementation describes dynamically loaded guest libraries. HLE-only modules, the native syscall table, boot callbacks and the unresolved-stub list lack resident entries in this block. Save states that predate library metadata reconstruct it from their relocated export tables.
- Jpcsp and uOFW both return directly from `sceKernelMaskLibraryEntries`. The inventory records this firmware no-op separately from the control-block behavior.

## Verification

- The guest regressions first failed on the missing 6.60 query. Two loaded PSP ELF modules now populate a known colliding bucket. Both aliases return the same block, guest code observes the entry pointers and list order, and unloading updates the list and bucket while preserving the other resident entry.
- The build, 978 unit tests, and 12 local server tests passed. `modules/loadexec/loader`, `modules/startoptions/startoptions`, and `modules/unresolved/unresolved` passed on the JIT and interpreter.
- After rebasing onto the concurrent GE geometry changes, the build, 980 unit tests, and 12 local server tests passed. `modules/unresolved/unresolved`, `gpu/clipping/homogeneous`, and `gpu/exact/lighting` passed on both engines.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
