# Kernel compression, cache, and RTC utilities

## Change

- Ported ten `UtilsForKernel` NIDs and `UtilsForUser.sceKernelRtcGetTick`. Cache and hash calls use the main branch's implementations. Kernel raw DEFLATE returns a pointer just past the compressed stream. The gzip entry point reuses the current CRC and trailer handling.
- Restored RTC registration, release, and guest callback dispatch. Registered functions receive the original guest pointers and the registration-time global pointer. Existing time functions continue to use their current defaults when no callback is registered.

## Verification

- Six guest syscall tests failed before the port on missing imports. They pass afterward on both backends, covering stored and compressed DEFLATE blocks, cursor and CRC writes, insufficient destination buffers, actual cache notifications, and RTC callback registration and release.
- PSP autotests `misc/libc`, `misc/dcache`, and `hash/sha1ctx` passed on both backends. Build and the 738-test Node unit bundle passed.
- The pinned audit reports 878 unregistered candidates. The new kernel NIDs are `23A0C5BA`, `3EE30821`, `41887EF4`, `78934841`, `79D1C3FA`, `840259F1`, `920F104A`, `B435DEC5`, `BFA98062`, and `E8DB3CE6`. The user RTC NID is `BDBFCA89`.

## Remaining risks

The saved guest hook addresses are exercised by synthetic code. RTC callback registration and compressor error details lack a hardware-generated fixture in the checked-in catalog.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
