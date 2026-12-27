# Emulate Media Engine power and clock controls in Archer Maclean’s Mercury

## Problem

After the kernel cache fix, selecting Archer Maclean’s Mercury in the U.S. collection showed three Media Engine import errors. A browser trace recorded one call each to `sceMeVideo_driver` NID `0xB655AD4E`, `sceMePowerControlDmacplusClock` and `sceMePowerControlAvcPower`. After dismissing the import notices, the main game could reach the Neon tutorial and run at its roughly 30 FPS cadence at 4×.

## Change

Register the two power imports. DMACPlus changes its bus clock bit while preserving the other gates. AVC power changes the power and reset bits and publishes the resulting bit in the Media Engine boot mailbox. These fields use the emulator's existing MMIO storage. [PSP export list](https://pspdev.github.io/psplibdoc/modules/me_wrapper.prx_sceMePower_driver.html) · [PSP hardware registers](https://www.psdevwiki.com/psp/Hardware_Registers#0xBC100000_System_control) · [Firmware power control reference](https://github.com/uofw/uofw/blob/master/src/kd/me_wrapper/me_wrapper.c#L276)

## Verification

- The new regression first failed because the driver library was missing. It now checks both directions of the power and clock transitions through the registered syscalls, including neighboring register bits and the AVC boot mailbox.
- The build, 691 unit tests, 12 serving tests and five integration cases passed. The cases covered the Media Engine audio FIFO and VRAM, MPEG playback, executable replacement and PSP data cache behavior.
- A fresh launch from the collection surfaced only `sceMeVideo_driver` NID `0xB655AD4E` before reaching the title screen. That call still needs investigation for the opening video.
- After dismissing the video notice, the new build ran Neon Tutorial Race 1 at 1920 × 1088. Analog input moved the mercury, and Chrome presented 157 frames over 5.212 seconds while the PSP clock advanced 5.215 seconds. No additional import notice appeared during gameplay. With [Mercury Meltdown already verified at 4×](2026-12-27-mercury-collection-kernel-cache.md), the collection moved from `@untested` to `ingame`. The Archer Maclean’s Mercury intro remains pending before promotion to `perfect`.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
