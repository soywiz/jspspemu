# Share ARK's reboot configuration with its ISO settings

## Changes

- `sctrlHENGetRebootexConfig` returns the stable guest address of the ARK-5 record and optionally copies all 576 bytes. The ISO path, boot mode, and disc type use the same guest record. The disc type setter and getter resolve under both SystemCtrl libraries, as specified by the CFW SDK. A standalone UMD path pointer from an older save state remains valid and is copied into the record when queried. [SDK layout](https://github.com/pspdev/psp-cfw-sdk/blob/186d295b5d04907934db744bb73bb28c9269fec9/include/rebootexconfig.h) · [ARK-5 initialization](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/rebootex.c)

## Verification

- Static assertions compiled for little-endian MIPS confirm the 576-byte SDK layout. Both guest modes first failed at the missing config import. They now verify the live pointer and optional copy, shared ISO settings, both disc-type libraries, exact copy bounds, and an invalid output address.
- After rebasing onto `d992be37`, the build, 1009 unit tests, and 12 local server tests passed. `modules/loadexec/loader`, `modules/queryinfo/queryinfo`, and `umd/api/api` passed on both engines. An initial run selected two names absent from the capture catalog and was rerun with the actual paths.
- The tested configuration represents an ordinary emulator session. ARK's firmware reboot sequence, runtime module records, and last-played restoration remain outside this fixture's coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
