# Connect the Syscon LED power command to the virtual indicators

## Change

`sceSyscon_driver/0x18BFBE65` controls the power, Memory Stick, and WLAN indicators. Cutting supply masks the visible output while the LED driver's GPIO phase continues at VBlank. Restoring supply exposes the current phase. Both virtual PSP models report the firmware's unsupported error for the Bluetooth indicator, which needs a newer Pommel revision. Invalid indices return the firmware index error. [uOFW Syscon implementation](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c) · [PSP firmware export catalog](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html)

## Verification

- Both guest-import tests initially failed with a missing NID. They now read the visible LED mask while toggling Syscon power, verify that blink timing continues while the indicator is dark, and restore the active phase through the emulator's save-state entry point. The fixtures use the virtual indicators. A physical comparison remains unverified.
- The build passed. Unit and server results were 1047/1047 and 12/12. `power/power`, `display/vblankphase`, and `misc/sdkver` passed in the JavaScript JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
