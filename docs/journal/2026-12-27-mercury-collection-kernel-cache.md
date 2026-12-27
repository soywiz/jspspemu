# Export kernel data cache writeback and invalidation for the Mercury collection

## Problem

Selecting Archer Maclean’s Mercury from the U.S. Mercury 2 for 1 Fun Pack (`ULUS10568`) ran its executable and surfaced an unlinked `UtilsForKernel.sceKernelDcacheWritebackInvalidateRange` import. The call used NID `0x34B9FA9E` with a 40-byte range at `0x09EBDC80`. The same NID was already implemented for `UtilsForUser`.

## Change

Expose the kernel export using the shared cache operation and invalidate notifications. Normalize the kernel address to the physical range before applying the operation, and preserve the user export’s address and size checks. The PSP export lists and PPSSPP register the same NID for both libraries. Jpcsp lists the operation in `UtilsForUser` with an empty body. [PSP export list](https://pspdev.github.io/psplibdoc/modules/utils.prx_UtilsForKernel.html) · [PPSSPP handler and export](https://github.com/hrydgard/ppsspp/blob/master/Core/HLE/sceKernel.cpp) · [Jpcsp user handler](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/HLE/modules/UtilsForUser.java)

## Verification

- The regression failed before the change because the kernel NID was missing. It now confirms that an invalid size preserves dirty data, the kernel alias writes back the requested line to the GE bus, the adjacent line stays dirty, and the original line sees a subsequent uncached store.
- The web build, 690 unit tests, 12 serving tests, and `misc/dcache`, `modules/loadexec/loader` and `gpu/ge/context` integration tests passed.
- The Chrome replay at 4× passed the cache call. The disc’s video codec then called `sceMeVideo_driver` NID `0xB655AD4E` and `sceMePower_driver` NID `0xB6FE3E62`. The opening still needs the Media Engine paths exercised by those imports before classifying the complete disc.
- A separate launch through the same selector reached the timed Astro Lab stage in Mercury Meltdown. Analog input moved the blob during 156 presentations in 5.214 seconds at 4×, with 5.228 seconds of guest time and no runtime dialog. The collection remains in `@untested` while the Archer Maclean’s Mercury launch is being investigated.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
