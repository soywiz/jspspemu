# Deliver guest RTC alarm transitions through Syscon

## Changes

- The RTC schedules an emulated deadline when the Syscon alarm callback is registered. Expiration and clearing produce the corresponding guest GPIO notification. Updating the alarm cancels the previous deadline. Hardware alarm status and RTC polling read the same tick, and Syscon uses the existing callback argument and global-pointer conventions. [uOFW alarm status and dispatch](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c) · [Firmware Syscon exports](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html)
- The deadline follows the running guest RTC. Sleep and wake from powered-off hardware, and the separate raw 32-bit Syscon clock and alarm registers, remain outside this path. The timed callback uses a serializable state callback.

## Verification

- The guest regressions first failed on the missing original callback import. They now verify the original and modern NIDs, delayed execution, deadline replacement, alarm state, clearing, deregistration, and the callback's saved GP and user argument.
- The build, 992 unit tests, and 12 local server tests passed. `rtc/rtc`, `rtc/arithmetic`, and `threads/alarm/alarm` passed on the JIT and interpreter. Those captures use the standard timing APIs. The guest regression checks the Syscon imports and RTC alarm interaction directly.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
