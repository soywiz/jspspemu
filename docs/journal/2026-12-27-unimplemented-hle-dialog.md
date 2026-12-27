# Report executed unimplemented PSP imports

## Problem

EyePet Adventures stayed on a black screen while polling a missing USB accessory function. The linker logged the missing import, but the game screen gave no explanation. Import warnings alone could not show which functions a game actually called.

## Change

An executed unlinked syscall now asks the player to show a dismissible system dialog with the library, known function name, and NID. The game still receives `ERROR_KERNEL_LIBRARY_IS_NOT_LINKED`. Dismissed warnings stay suppressed for that launch, including across `sceKernelLoadExec` and save-state loads. The existing serializable callback keeps its identifier and receives the live syscall record, so restored imports still have their original names.

## Verification

The guest-link regression test first failed because the unlinked call showed no diagnostic. It now covers the absence of a popup during linking, error return and one notification on repeated calls after loading a state. The build, 681 unit tests, and 12 local server tests passed. Chromium showed the EyePet warning with `sceUsbAccGetAuthStat` and `0x79A1C743`, and the popup stayed dismissed while the guest kept calling it. The bundled Cube demo presented frames without an unexpected dialog.

Both screenshots show the first seconds of the same EyePet Adventures launch at 4× without a connected camera. The before run suppressed the new diagnostic callback in the test browser. The after run shows the production dialog over the same screen.

![EyePet Adventures startup before the diagnostic appeared](images/2026-12-27-unimplemented-hle-dialog/before.png)

![EyePet Adventures showing the missing PSP function and NID](images/2026-12-27-unimplemented-hle-dialog/after.png)

The diagnostic identifies unresolved imports that are executed. Calls to registered HLE implementations can still fail for other reasons.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
