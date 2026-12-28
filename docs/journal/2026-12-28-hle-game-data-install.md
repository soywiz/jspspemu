# PSP game data installation

## Problem

The utility HLE checked the install parameter size but returned a generic error for valid requests. Three lifecycle imports were unresolved.

## Change

- The five install calls now follow the utility dialog lifecycle, accept the 0x590 and 0x598 parameter sizes, and copy files from the mounted UMD install directory to the named Memory Stick directory. Each update performs a bounded transfer and publishes progress to guest RAM.
- Successful installs write the supplied title, detail, directory, and parental metadata to `PARAM.SFO` while preserving valid existing fields. Abort stops future writes after any storage operation already in flight and keeps the partial installation.
- Mode 1 can request confirmation through the emulator overlay. Progress is available to the guest. The firmware progress UI and exact timing of the firmware worker remain unverified. Missing source data and removed or read-only storage report errors.

## Verification

- The guest regressions first failed on the generic error. Both pass through the JIT and interpreter with synthetic files mounted as a UMD and a storage-backed Memory Stick. They verify multi-update copy, truncation, an empty file, existing SFO fields, both request sizes, abort, invalid mode, removed storage, and missing install data.
- Build, 828 Node tests, and 12 local server tests passed on `main` through `5d4fb65d` with the HLE changes applied. Six PSP dialog and savedata fixtures passed on the JIT and three passed on the interpreter. The catalog has no fixture for the actual UMD installation.
- The pinned audit reports 685 unresolved candidates, down three from the USB wait checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
