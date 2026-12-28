# Deliver PSP power idle callbacks on guest VBlank

## Change

The public and driver power imports now share eight idle timer slots. The driver installs guest callbacks with a 64-bit duration and a caller argument. VBlank handles expiry and reset, honors the AC and tick attributes, and supplies the slot, elapsed microseconds, and caller argument in the guest registers. The enable API restores the selected slot. Firmware disable masks that slot and all lower slots. The public and kernel suspend-library tick exports use the same state and mask. [uOFW idle timer implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/idleTimer.c) · [Firmware driver export catalog](https://pspdev.github.io/psplibdoc/modules/power.prx_scePower_driver.html)

## Verification

- Both guest-import fixtures failed on the missing driver registration export before the change. They pass in the JIT and interpreter. The test uses a MIPS callback to record the slot, elapsed time, and call count. It covers distinct reset masks, duplicate registration, status output, disable and re-enable, AC connection changes, and save-state restore.
- Build passed. Unit and server results were 1054/1054 and 12/12. The PSP captures `power/power`, `power/cpu`, `power/volatile/lock`, `display/vblankphase`, and `threads/callbacks/callbacks` passed on both engines.
- System applet inactivity policies and full machine suspend and resume remain separate compatibility gaps. Tests use caller-installed timers and the virtual battery. Hardware comparison of the idle callbacks remains unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
