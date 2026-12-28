# Identify an active ARK launcher by its executable path

## Changes

- `ArkCtrl` now resolves `sctrlArkIsLauncher`. It compares the current PSP executable path with the shared ARK installation path and launcher name. An empty launcher field selects `VBOOT.PBP`. The comparison is case-sensitive, following ARK-5. PPSSPP's handler always returns false. [ARK-5 implementation](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/exitgame.c) · [ARK-5 export](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/exports.exp)

## Verification

- Both guest engine regressions first failed at the missing import after the fixture was adjusted to pass an explicit emulator context. They now verify the default launcher, an executable with the same basename in another directory, a configured launcher on internal storage, and case-sensitive matching.
- The build, 1004 unit tests, and 12 local server tests passed. `modules/loadexec/loader` and `loader/bss/bss` passed in both engines. These captures exercise the executable-loading path. The import itself was tested with an executable path supplied by the fixture. Booting an ARK firmware image remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
