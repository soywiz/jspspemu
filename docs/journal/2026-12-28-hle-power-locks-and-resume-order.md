# Track nested power locks and unwind resume handlers in reverse order

## Change

The power driver and kernel suspend imports share a kernel lock count. The user-facing power imports share a separate user count. Unlock returns the remaining count for the selected caller class and leaves an empty count at zero. User calls validate the lock type. Firmware ignores the type on the kernel unlock path. The power request worker and its deferred system transitions are still pending. [uOFW power switch implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c)

The suspend dispatcher visits handlers from slot 0 to slot 31. Resume now visits the same range in reverse while preserving the separately registered resume callbacks and their global pointers. Jpcsp dispatches both ranges forward. The reconstructed system-memory module and its comments show the reverse loop for resume. [uOFW suspend dispatcher](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/suspend.c) · [Jpcsp suspend driver](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceSuspendForKernel.java)

## Verification

- Both lock fixtures initially failed because the public power import accepted an invalid type. The JIT and interpreter fixtures now exercise nested calls across the user, kernel, and driver exports. They observe independent remaining counts and repeated unlock behavior.
- Both handler-order fixtures initially observed the high slot last during resume. They now verify that both callbacks execute and the low slot runs last during resume, while the high slot runs last during suspend.
- Build passed. Unit and server results were 1056/1056 and 12/12. The PSP captures `power/power`, `power/volatile/lock`, `threads/threads/suspend`, and `display/vblankphase` passed on both engines. The exact nested counts and handler order use controlled MIPS guest fixtures. A physical suspend or resume remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
