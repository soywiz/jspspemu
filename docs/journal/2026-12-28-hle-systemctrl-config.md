# Share ARK and SE configuration through the guest libraries

## Changes

- The SystemCtrl and ArkCtrl imports share real kernel-memory records. ARK reads and writes its 148-byte configuration. The SE getter copies the 36-byte aligned ARK-4 record and the setter updates its 34 field bytes. PPSSPP reserves and copies 64 bytes on reads, and Jpcsp uses a different 72-byte layout. The selected bounds follow the ARK-4 ABI and preserve the destination bytes past it. [ARK configuration](https://github.com/PSP-Archive/ARK-4/blob/main/common/include/ark.h) · [SE layout and accessors](https://github.com/PSP-Archive/ARK-4/blob/main/core/systemctrl/src/sctrl_se.c) · [PPSSPP SystemCtrl](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp)
- The UMD path and boot mode share one copy across both SystemCtrl libraries. The path uses the 256-byte ARK record and the mode uses the firmware's one-byte field. These settings are local to the emulated runtime. The imports exercise the recorded path and mode. Applying custom firmware settings during a shell reboot remains unverified. [ARK reboot record](https://github.com/PSP-Archive/ARK-4/blob/main/common/include/rebootconfig.h)
- Reviewed the four `sceGameUpdate` lifecycle placeholders, four internal PPSSPP POPS syscalls, and the placeholder launcher exit. They remain unresolved in the raw registration report. [PPSSPP game update](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceGameUpdate.cpp) · [PPSSPP POPS helpers](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/PopsBoot.cpp)

## Verification

- The guest regressions first failed on missing configuration imports. They now verify alias sharing, bounded copies, default values, invalid inputs, pointer stability, byte truncation of the boot mode, overlapping UMD path input, and path clearing.
- The build, 976 unit tests, and 12 local server tests passed. `modules/loadexec/loader` and `modules/startoptions/startoptions` passed on both engines. The dedicated guest fixtures exercise the custom firmware imports directly.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
