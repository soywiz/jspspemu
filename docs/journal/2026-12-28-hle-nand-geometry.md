# PSP NAND geometry driver imports

## Change

- `sceNand_driver` reports 512 bytes per page, 32 pages per block, and 2,048 or 4,096 blocks for the two emulated PSP models. The model selection agrees with `sceKernelGetModel`.
- Jpcsp annotates the three functions in its `sceNand` Java class. The firmware export database and uOFW both place them in `sceNand_driver`. The audit retains the three reference-side names with their library mismatch recorded. The pinned references also list other NAND calls that require a device model with raw pages, spare bytes, and write behavior.

## Verification

- The guest regressions first failed on the missing firmware import. They now pass through both CPU backends for both models and verify the library name and exact geometry.
- Build, 832 Node tests, and 12 local server tests passed. Three PSP kernel memory, module, and Memory Stick fixtures passed on the JIT and two passed on the interpreter. The test catalog has no direct NAND geometry fixture.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
